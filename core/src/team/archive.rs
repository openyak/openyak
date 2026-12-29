//! Every change reads, writes and sends the whole live team, so it must not
//! grow with age. Older chat, runs and events move to their own rows and are
//! read back only when someone scrolls up or opens an old goal. Nothing is
//! deleted, and no decision about current work depends on an archived row.
use super::*;
use std::collections::{HashMap, HashSet};

/// Move a batch once a list passes its limit, not one row per change.
struct Window {
    keep: usize,
    limit: usize,
}
const MESSAGES: Window = Window {
    keep: 120,
    limit: 160,
};
const RUNS: Window = Window {
    keep: 200,
    limit: 260,
};
const GOALS: Window = Window {
    keep: 40,
    limit: 60,
};
const EVENTS: Window = Window {
    keep: 200,
    limit: 300,
};
const PAGE: usize = 60;

impl Window {
    fn excess(&self, count: usize) -> usize {
        if count > self.limit {
            count - self.keep
        } else {
            0
        }
    }
}

pub(super) const SCHEMA: &str = "CREATE TABLE IF NOT EXISTS team_archive(
    pos INTEGER PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    kind TEXT NOT NULL, scope TEXT NOT NULL, client_id TEXT NOT NULL, body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS team_archive_scope ON team_archive(project_id,kind,scope,pos);
    CREATE INDEX IF NOT EXISTS team_archive_client ON team_archive(project_id,client_id);";

fn put(
    c: &Connection,
    t: &Team,
    kind: &str,
    scope: &str,
    client: &str,
    body: &Value,
) -> Result<()> {
    c.prepare_cached(
        "INSERT INTO team_archive(project_id,kind,scope,client_id,body) VALUES(?1,?2,?3,?4,?5)",
    )?
    .execute(params![t.project_id, kind, scope, client, body.to_string()])?;
    Ok(())
}

/// Remove and return the items `take` selects, keeping the order of the rest.
fn drain<T>(list: &mut Vec<T>, mut take: impl FnMut(&T) -> bool) -> Vec<T> {
    let (out, rest) = std::mem::take(list).into_iter().partition(|v| take(v));
    *list = rest;
    out
}

/// A question withdrawn from the queue was never sent, so it is never shown.
pub(super) fn withdrawn(t: &Team) -> HashSet<String> {
    t.attempts
        .iter()
        .filter(|a| {
            a.kind == "dialog"
                && a.call.is_none()
                && a.status == "cancelled"
                && a.started_at.is_none()
        })
        .map(|a| a.client_id.clone())
        .collect()
}

pub(super) fn trim(c: &Connection, t: &mut Team) -> Result<()> {
    messages(c, t)?;
    goals(c, t)?;
    runs(c, t)?;
    let extra = EVENTS.excess(t.events.iter().filter(|e| e.goal_id.is_none()).count());
    let mut left = extra;
    let old = drain(&mut t.events, |e| {
        let take = left > 0 && e.goal_id.is_none();
        left -= take as usize;
        take
    });
    for e in old {
        put(c, t, "event", "", "", &json!(e))?;
    }
    Ok(())
}

fn messages(c: &Connection, t: &mut Team) -> Result<()> {
    let mut counts: HashMap<String, usize> = HashMap::new();
    for m in &t.messages {
        *counts.entry(m.bot_id.clone()).or_default() += 1;
    }
    counts.retain(|_, n| {
        *n = MESSAGES.excess(*n);
        *n > 0
    });
    if counts.is_empty() {
        return Ok(());
    }
    // A draft waiting for the owner, a question waiting for a reply and the
    // receipt that prevents handing over the same minutes twice stay in reach.
    let mut pinned: HashSet<String> = t
        .proposals
        .iter()
        .filter(|p| p.status == "pending")
        .map(|p| p.id.clone())
        .collect();
    pinned.extend(
        t.attempts
            .iter()
            .filter(|a| a.live())
            .map(|a| a.client_id.clone()),
    );
    let old = drain(&mut t.messages, |m| {
        let Some(left) = counts.get_mut(&m.bot_id).filter(|n| **n > 0) else {
            return false;
        };
        *left -= 1;
        !pinned.contains(&m.id)
            && !pinned.contains(&m.client_id)
            && !m.client_id.starts_with("minutes-")
    });
    let ids: HashSet<_> = old.iter().map(|m| m.id.clone()).collect();
    let mut drafts: HashMap<_, _> = drain(&mut t.proposals, |p| ids.contains(&p.id))
        .into_iter()
        .map(|p| (p.id.clone(), p))
        .collect();
    let hidden = withdrawn(t);
    for m in old {
        let unsent = m.role == "user" && hidden.contains(&m.client_id);
        let kind = if unsent { "withdrawn" } else { "message" };
        put(
            c,
            t,
            kind,
            &m.bot_id,
            &m.client_id,
            &json!({"message":m, "proposal":drafts.remove(&m.id)}),
        )?;
        if !unsent {
            *t.archived.entry(m.bot_id).or_default() += 1;
        }
    }
    Ok(())
}

fn goals(c: &Connection, t: &mut Team) -> Result<()> {
    let busy: HashSet<_> = t
        .attempts
        .iter()
        .filter(|a| a.live())
        .filter_map(|a| a.goal_id.clone())
        .collect();
    let mut closed: Vec<_> = t
        .goals
        .iter()
        .filter(|g| g.closed() && !g.history_archived && !busy.contains(&g.id))
        .map(|g| (g.updated_at.clone(), g.id.clone()))
        .collect();
    let extra = GOALS.excess(closed.len());
    if extra == 0 {
        return Ok(());
    }
    closed.sort();
    let old: HashSet<_> = closed.into_iter().take(extra).map(|(_, id)| id).collect();
    let ours = |id: &Option<String>| id.as_ref().is_some_and(|id| old.contains(id));
    for a in drain(&mut t.attempts, |a| a.kind != "dialog" && ours(&a.goal_id)) {
        let scope = a.goal_id.clone().unwrap_or_default();
        put(c, t, "attempt", &scope, &a.client_id, &json!(a))?;
    }
    for e in drain(&mut t.events, |e| ours(&e.goal_id)) {
        let scope = e.goal_id.clone().unwrap_or_default();
        put(c, t, "event", &scope, "", &json!(e))?;
    }
    for g in t.goals.iter_mut().filter(|g| old.contains(&g.id)) {
        g.history_archived = true;
    }
    Ok(())
}

/// Finished chat and call turns whose message is no longer in reach.
fn runs(c: &Connection, t: &mut Team) -> Result<()> {
    let extra = RUNS.excess(t.attempts.iter().filter(|a| a.kind == "dialog").count());
    if extra == 0 {
        return Ok(());
    }
    let shown: HashSet<_> = t.messages.iter().map(|m| m.client_id.clone()).collect();
    let mut left = extra;
    let old = drain(&mut t.attempts, |a| {
        if left == 0 || a.kind != "dialog" {
            return false;
        }
        left -= 1;
        !a.live() && !shown.contains(&a.client_id)
    });
    for a in old {
        put(c, t, "run", &a.bot_id, &a.client_id, &json!(a))?;
    }
    Ok(())
}

/// A request ID stays used after its message leaves the live state. Returns
/// true for a retry of the same request, which has already been carried out.
pub(super) fn sent(c: &Connection, t: &Team, p: &Value) -> Result<bool> {
    let Some(client) = p["client_id"].as_str() else {
        return Ok(false);
    };
    let rows: Vec<String> = c
        .prepare_cached(
            "SELECT body FROM team_archive WHERE project_id=?1 AND client_id=?2
             AND kind IN ('message','withdrawn')",
        )?
        .query_map(params![t.project_id, client], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    for row in rows {
        let m = &serde_json::from_str::<Value>(&row)?["message"];
        if m["role"] != "user" {
            continue;
        }
        ensure!(
            m["bot_id"] == p["bot_id"] && m["text"].as_str() == p["text"].as_str().map(str::trim),
            tr("This request ID has already been used.", "该请求编号已使用")
        );
        return Ok(true);
    }
    Ok(false)
}

/// One page of older chat, oldest first. Pass `before` back for the next one.
pub(super) fn chat(c: &Connection, project: &str, p: &Value) -> Result<Value> {
    let rows: Vec<(i64, String)> = c
        .prepare_cached(
            "SELECT pos,body FROM team_archive WHERE project_id=?1 AND kind='message' AND scope=?2
             AND pos<?3 ORDER BY pos DESC LIMIT ?4",
        )?
        .query_map(
            params![
                project,
                required(p, "bot_id", 128)?,
                p["before"].as_i64().unwrap_or(i64::MAX),
                PAGE as i64 + 1
            ],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?
        .collect::<rusqlite::Result<_>>()?;
    let more = rows.len() > PAGE;
    let page = &rows[..rows.len().min(PAGE)];
    let (mut messages, mut proposals) = (vec![], vec![]);
    for (_, body) in page.iter().rev() {
        let mut v: Value = serde_json::from_str(body)?;
        messages.push(v["message"].take());
        if !v["proposal"].is_null() {
            proposals.push(v["proposal"].take());
        }
    }
    Ok(json!({"messages":messages, "proposals":proposals,
        "before": page.last().filter(|_| more).map(|(pos, _)| pos)}))
}

/// Runs and events of a goal that was closed long ago.
pub(super) fn goal(c: &Connection, project: &str, p: &Value) -> Result<Value> {
    let goal = required(p, "goal_id", 128)?;
    let mut query = c.prepare_cached(
        "SELECT body FROM team_archive WHERE project_id=?1 AND kind=?2 AND scope=?3 ORDER BY pos",
    )?;
    let mut list = |kind: &str| -> Result<Vec<Value>> {
        query
            .query_map(params![project, kind, goal], |r| r.get::<_, String>(0))?
            .map(|row| Ok(serde_json::from_str(&row?)?))
            .collect()
    };
    let mut attempts = list("attempt")?;
    for a in &mut attempts {
        a.as_object_mut().unwrap().remove("instruction");
    }
    Ok(json!({"attempts":attempts, "events":list("event")?}))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn db() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "PRAGMA foreign_keys=ON;
             CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT,path TEXT,created_at TEXT);
             CREATE TABLE tasks(id TEXT PRIMARY KEY);
             INSERT INTO projects VALUES('p','p','/tmp/p','');",
        )
        .unwrap();
        schema(&c).unwrap();
        c
    }
    fn exchange(t: &mut Team, bot: &str, n: usize) {
        let client = format!("{bot}-{n}");
        t.push_message(bot, None, "user", &format!("question {n}"), &client);
        t.push_message(bot, None, "bot", &format!("answer {n}"), &client);
        t.attempts.push(Attempt {
            id: format!("{client}-run"),
            kind: "dialog".into(),
            bot_id: bot.into(),
            client_id: client,
            status: "done".into(),
            started_at: Some(now()),
            ..Default::default()
        });
    }

    #[test]
    fn long_chats_stay_small_and_nothing_is_lost() {
        let c = db();
        let mut t = Team {
            project_id: "p".into(),
            ..Default::default()
        };
        exchange(&mut t, "b", 0);
        let ask = t.messages[0].clone();
        for n in 1..1000 {
            exchange(&mut t, "a", n);
            persist(&c, &mut t).unwrap();
        }
        let t = load(&c, "p").unwrap();
        assert!(
            t.messages.len() <= MESSAGES.limit + 2,
            "{}",
            t.messages.len()
        );
        assert!(t.attempts.len() <= RUNS.limit, "{}", t.attempts.len());
        // A quiet contact keeps its chat however busy another one is.
        assert!(t.messages.iter().any(|m| m.id == ask.id));
        assert_eq!(t.messages.last().unwrap().text, "answer 999");

        let (mut texts, mut before) = (vec![], Value::Null);
        loop {
            let page = chat(&c, "p", &json!({"bot_id":"a","before":before})).unwrap();
            let mut part: Vec<_> = page["messages"]
                .as_array()
                .unwrap()
                .iter()
                .map(|m| m["text"].as_str().unwrap().to_owned())
                .collect();
            part.append(&mut texts);
            texts = part;
            before = page["before"].clone();
            if before.is_null() {
                break;
            }
        }
        assert_eq!(texts.len() as u64, t.archived["a"]);
        texts.extend(
            t.messages
                .iter()
                .filter(|m| m.bot_id == "a")
                .map(|m| m.text.clone()),
        );
        let expected: Vec<_> = (1..1000)
            .flat_map(|n| [format!("question {n}"), format!("answer {n}")])
            .collect();
        assert_eq!(texts, expected);
    }

    #[test]
    fn an_archived_request_cannot_run_twice() {
        let c = db();
        let mut t = Team {
            project_id: "p".into(),
            ..Default::default()
        };
        for n in 0..200 {
            exchange(&mut t, "a", n);
        }
        persist(&c, &mut t).unwrap();
        assert!(!t.messages.iter().any(|m| m.client_id == "a-3"));
        let same = json!({"client_id":"a-3","bot_id":"a","text":" question 3 "});
        assert!(sent(&c, &t, &same).unwrap());
        assert!(sent(
            &c,
            &t,
            &json!({"client_id":"a-3","bot_id":"a","text":"other"})
        )
        .is_err());
        assert!(!sent(&c, &t, &json!({"client_id":"new","bot_id":"a","text":"hi"})).unwrap());
    }

    #[test]
    fn pending_drafts_live_questions_and_withdrawn_ones_are_handled() {
        let c = db();
        let mut t = Team {
            project_id: "p".into(),
            ..Default::default()
        };
        for n in 0..200 {
            exchange(&mut t, "a", n);
        }
        t.attempts[1].status = "queued".into();
        t.attempts[2].status = "cancelled".into();
        t.attempts[2].started_at = None;
        persist(&c, &mut t).unwrap();
        assert!(t.messages.iter().any(|m| m.client_id == "a-1"));
        assert!(t.attempts.iter().any(|a| a.client_id == "a-1"));
        let mut before = Value::Null;
        loop {
            let page = chat(&c, "p", &json!({"bot_id":"a","before":before})).unwrap();
            assert!(!page.to_string().contains("\"question 2\""));
            before = page["before"].clone();
            if before.is_null() {
                break;
            }
        }
    }

    #[test]
    fn old_closed_goals_keep_their_timeline_on_request() {
        let c = db();
        let mut t = Team {
            project_id: "p".into(),
            ..Default::default()
        };
        for n in 0..100 {
            let id = format!("g{n:03}");
            t.goals.push(Goal {
                id: id.clone(),
                status: if n == 0 { "paused" } else { "delivered" }.into(),
                updated_at: format!("2026-01-01T00:{:02}:{:02}Z", n / 60, n % 60),
                ..Default::default()
            });
            t.attempts.push(Attempt {
                id: format!("run-{id}"),
                kind: "work".into(),
                status: "done".into(),
                goal_id: Some(id.clone()),
                instruction: "private".into(),
                ..Default::default()
            });
            t.event(Some(&id), None, "delivered", "ok");
        }
        persist(&c, &mut t).unwrap();
        let t = load(&c, "p").unwrap();
        assert_eq!(t.goals.len(), 100);
        assert_eq!(t.attempts.len(), GOALS.keep + 1); // The paused goal can still resume.
        assert!(!t.goals[0].history_archived && t.goals[1].history_archived);
        let old = goal(&c, "p", &json!({"goal_id":"g001"})).unwrap();
        assert_eq!(old["attempts"][0]["id"], "run-g001");
        assert_eq!(old["events"][0]["kind"], "delivered");
        assert!(!old.to_string().contains("private"));
    }
}
