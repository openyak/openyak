//! Team state is a versioned per-project aggregate. Only the Core can write it.
//! The aggregate, durable queue, decision inbox and event log commit in one SQLite
//! transaction. Private runtime transcripts remain in the existing Task store.
// Select the language before formatting so interpolation remains type checked.
macro_rules! localized {
    ($en:literal, $zh:literal $(, $arg:expr)* $(,)?) => {
        if $crate::team::english() {
            format!($en $(, $arg)*)
        } else {
            format!($zh $(, $arg)*)
        }
    };
}

mod action;
mod archive;
mod cleanup;
#[cfg(test)]
mod contract;
mod delivery;
mod invitations;
mod live;
mod locale;
mod model;
mod org;
mod prompt;
mod proposal;
mod runtime;
mod schedule;
mod secretary;
mod steering;
pub(crate) use steering::{finish_steer, next_steer};
#[cfg(test)]
mod tests;
mod work;
mod workspace;

use crate::{
    agents::Job,
    store::{new_id, now, Part, Store},
    Ctx,
};
use action::Action;
use anyhow::{bail, ensure, Context, Result};
use chrono::Utc;
pub(crate) use cleanup::{conversation_ended, project_deleted};
use locale::{english, tr};
use model::*;
use proposal::Proposal;
pub(crate) use runtime::{finished, profile, publish_prediction, scope_request, stage, start};
use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use schedule::ScheduleChange;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tracing::warn;

pub fn backup(c: &Connection, path: &Path) -> Result<()> {
    let dest = path.with_extension("before-teams.db");
    if !dest.exists() && c.table_exists(None, "projects")? && !c.table_exists(None, "team_state")? {
        let tmp = path.with_extension(format!("{}.bak", new_id()));
        c.execute("VACUUM INTO ?1", [tmp.to_string_lossy().as_ref()])?;
        std::fs::rename(tmp, dest)?;
    }
    Ok(())
}

pub fn schema(c: &Connection) -> Result<()> {
    c.execute_batch(
        "CREATE TABLE IF NOT EXISTS team_state(
        project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        schema_version INTEGER NOT NULL DEFAULT 1,
        body TEXT NOT NULL, active INTEGER NOT NULL, next_due INTEGER);
        CREATE TABLE IF NOT EXISTS team_tasks(
        task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        attempt_id TEXT NOT NULL UNIQUE, cwd TEXT NOT NULL, pending TEXT);
        CREATE INDEX IF NOT EXISTS team_tasks_project ON team_tasks(project_id);",
    )?;
    c.execute_batch(archive::SCHEMA)?;
    Ok(())
}

pub fn is_internal(id: &str) -> bool {
    id.starts_with("team-")
}
pub fn task_cwd(store: &Store, id: &str) -> Result<String> {
    let c = store.conn.lock().unwrap();
    Ok(
        c.query_row("SELECT cwd FROM team_tasks WHERE task_id=?1", [id], |r| {
            r.get(0)
        })?,
    )
}
fn owner(c: &Connection, task: &str) -> Result<String> {
    Ok(c.query_row(
        "SELECT project_id FROM team_tasks WHERE task_id=?1",
        [task],
        |r| r.get(0),
    )?)
}

fn load(c: &Connection, id: &str) -> Result<Team> {
    let data: Option<(i32, String)> = c
        .query_row(
            "SELECT schema_version,body FROM team_state WHERE project_id=?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?;
    let mut team = if let Some((v, s)) = data {
        ensure!(
            v == 1,
            tr(
                "Update OpenYak before opening this team.",
                "请升级 OpenYak 后再打开团队"
            )
        );
        serde_json::from_str::<Team>(&s)?
    } else {
        Team {
            project_id: id.into(),
            ..Default::default()
        }
    };
    let path: String = c
        .query_row("SELECT path FROM projects WHERE id=?1", [id], |r| r.get(0))
        .optional()?
        .context(tr("Project not found.", "项目不存在"))?;
    team.managed = c
        .path()
        .and_then(|db| Path::new(db).parent())
        .is_some_and(|root| {
            let expected = root.join("managed");
            let actual = Path::new(&path).parent();
            // macOS can expose /var as /private/var through SQLite.
            let normalize = |path: &Path| {
                if cfg!(target_os = "macos") && path.starts_with("/private/var") {
                    Path::new("/var").join(path.strip_prefix("/private/var").unwrap())
                } else {
                    path.to_owned()
                }
            };
            actual.is_some_and(|p| normalize(p) == normalize(&expected))
        });
    Ok(team)
}

fn persist(c: &Connection, t: &mut Team) -> Result<()> {
    #[cfg(debug_assertions)]
    debug_assert_eq!(t.unknown_word(), None);
    t.reconcile_steers();
    archive::trim(c, t)?;
    t.seq += 1;
    let due = t
        .schedules
        .iter()
        .filter(|s| {
            s.enabled
                && t.settings.enabled
                && (s.kind != "reminder" || t.available(&s.bot_id).is_ok())
        })
        .filter_map(|s| {
            s.next_at
                .parse::<chrono::DateTime<Utc>>()
                .ok()
                .map(|d| d.timestamp_millis())
        })
        .chain(
            t.calls
                .iter()
                .filter(|_| t.settings.enabled)
                .filter_map(live::Call::due),
        )
        .min();
    let active = t.settings.enabled
        && t.attempts.iter().any(|a| {
            a.live()
                && (a.kind == "dialog"
                    || a.goal_id
                        .as_ref()
                        .is_some_and(|id| t.goal(id).is_ok_and(Goal::active)))
        });
    c.execute("INSERT INTO team_state(project_id,body,active,next_due) VALUES(?1,?2,?3,?4)
        ON CONFLICT(project_id) DO UPDATE SET body=excluded.body,active=excluded.active,next_due=excluded.next_due",
        params![t.project_id,serde_json::to_string(t)?,active,due])?;
    Ok(())
}

fn snapshot(ctx: &Ctx, t: &Team) -> Result<Value> {
    desktop_view(t, &ctx.agents.team_engines())
}

/// What the desktop reads. Keep app/src/shared/team.ts in step with it.
fn desktop_view(t: &Team, engines: &[String]) -> Result<Value> {
    let mut v = serde_json::to_value(t)?;
    v["engines"] = json!(engines);
    v.as_object_mut().unwrap().remove("meeting_question");
    v.as_object_mut().unwrap().remove("placeholder_name");
    // Retain idempotency for retries, but a withdrawn queue item was never
    // sent. It must not reappear in the chat after refresh or restart.
    let withdrawn = archive::withdrawn(t);
    if !withdrawn.is_empty() {
        v["messages"].as_array_mut().unwrap().retain(|m| {
            m["role"] != "user"
                || !m["client_id"]
                    .as_str()
                    .is_some_and(|id| withdrawn.contains(id))
        });
    }
    // The desktop only needs the attempt timeline, not the internal instructions.
    for a in v["attempts"].as_array_mut().unwrap() {
        a.as_object_mut().unwrap().remove("instruction");
    }
    Ok(v)
}

// Only reuse a title the owner saw and approved. A direct assignment or
// scheduled goal may have a private message as its fallback title.
fn adopt_project_title(c: &Connection, team: &mut Team) -> Result<bool> {
    let Some(placeholder) = &team.placeholder_name else {
        return Ok(false);
    };
    let Some(title) = team.proposals.iter().find_map(|plan| match &plan.draft {
        proposal::Draft::Goal { title, .. } if plan.status == "applied" => Some(title.trim()),
        _ => None,
    }) else {
        return Ok(false);
    };
    // A manual rename always wins, including while approval is in flight.
    let renamed = team.managed
        && c.execute(
            "UPDATE projects SET name=?1 WHERE id=?2 AND name=?3",
            params![title, team.project_id, placeholder],
        )? == 1;
    team.placeholder_name = None;
    Ok(renamed)
}

// Never hold the store lock while calling the agent pool or doing filesystem work.
fn change<R>(
    ctx: &Ctx,
    id: &str,
    f: impl FnOnce(&Connection, &mut Team) -> Result<(R, bool)>,
) -> Result<(Team, R)> {
    let mut store = ctx.store.conn.lock().unwrap();
    let tx = store.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut team = load(&tx, id)?;
    let before = team.events.len();
    let running: Vec<_> = team
        .attempts
        .iter()
        .filter(|a| a.status == "running")
        .filter_map(|a| a.task_id.clone())
        .collect();
    let (result, changed) = f(&tx, &mut team)?;
    let project_renamed = changed && adopt_project_title(&tx, &mut team)?;
    let note = team.events[before..]
        .iter()
        .rev()
        .find(|e| {
            matches!(
                e.kind.as_str(),
                "decision" | "delivered" | "failed" | "digest" | "call"
            )
        })
        .cloned();
    if changed {
        persist(&tx, &mut team)?;
    }
    tx.commit()?;
    drop(store);
    if changed {
        for task in running {
            match team.active_task(&task) {
                Err(_) => ctx.agents.drop_task(&task),
                // One worker wake per committed update. Acknowledging the first
                // also drains corrections queued before the worker opened.
                Ok(active)
                    if team.attempts.iter().any(|a| {
                        a.status == "queued" && a.steer_attempt_id.as_ref() == Some(&active.id)
                    }) =>
                {
                    ctx.agents.check_steering(&task)
                }
                Ok(_) => {}
            }
        }
        if team
            .attempts
            .iter()
            .any(|a| a.status == "queued" && a.steer_attempt_id.is_none())
        {
            ctx.agents.team_wake.notify_one();
        }
        ctx.out.notify("team.changed",json!({"project_id":id,"seq":team.seq,"project_renamed":project_renamed,"kind":note.as_ref().map(|e|e.kind.as_str()),"text":note.as_ref().map(|e|clip(&e.text,200))}));
    }
    Ok((team, result))
}

// Called while holding the same transaction that mutates the project.
pub fn check_inactive(c: &Connection, id: &str) -> Result<()> {
    if !c.query_row(
        "SELECT EXISTS(SELECT 1 FROM team_state WHERE project_id=?1)",
        [id],
        |r| r.get::<_, bool>(0),
    )? {
        return Ok(());
    }
    let mut t = load(c, id)?;
    ensure!(
        !t.attempts.iter().any(Attempt::live)
            && !t.goals.iter().any(|g| !g.closed())
            && !t.schedules.iter().any(|s| s.enabled) && !t.calls.iter().any(|c|c.status=="live" || c.due().is_some()),
        tr("End calls, cancel unfinished goals and disable schedules before changing folders or removing this project.", "请先结束通话、取消未完成的目标并关闭计划和预约，再更改目录或删除项目")
    );
    // A draft about the old source must not authorize work in a new directory.
    t.invalidate_proposals(None);
    t.source_revision += 1;
    persist(c, &mut t)?;
    Ok(())
}

fn data_root(ctx: &Ctx) -> Result<PathBuf> {
    Ok(Path::new(&ctx.projectless_dir)
        .parent()
        .context(tr("App data folder unavailable.", "应用数据目录不可用"))?
        .to_path_buf())
}
pub fn handles(method: &str) -> bool {
    method == "project.managed"
        || [
            "team.",
            "bot.",
            "goal.",
            "dialog.",
            "decision.",
            "proposal.",
            "attempt.",
            "schedule.",
        ]
        .iter()
        .any(|p| method.starts_with(p))
}
pub fn rpc(ctx: &Arc<Ctx>, method: &str, p: Value) -> Result<Value> {
    if method == "team.language" {
        locale::set_language(required(&p, "language", 5)?)?;
        return Ok(Value::Null);
    }
    if method == "team.start" {
        let key = required(&p, "client_id", 32)?;
        ensure!(
            key.len() == 32 && key.bytes().all(|b| b.is_ascii_hexdigit()),
            "Invalid start ID"
        );
        let name = required(&p, "name", 80)?;
        let text = required(&p, "text", 16000)?;
        let id = format!("start-{key}");
        let mut team = Team {
            project_id: id.clone(),
            managed: true,
            placeholder_name: (p["auto_name"] == true).then(|| name.to_owned()),
            ..Default::default()
        };
        team.bootstrap(name, &ctx.agents.team_engines())?;
        team.send(
            &json!({"client_id":key, "bot_id":team.settings.default_bot_id, "text":text,
                          "predictions":p["predictions"]}),
            false,
        )?;
        // The project, contacts and first message must survive a restart together.
        // A retried IPC request gets the existing project without another run.
        let dir = data_root(ctx)?.join("managed").join(new_id());
        std::fs::create_dir_all(&dir)?;
        let mut insert = || -> Result<bool> {
            let mut store = ctx.store.conn.lock().unwrap();
            let tx = store.transaction_with_behavior(TransactionBehavior::Immediate)?;
            if tx.execute(
                "INSERT OR IGNORE INTO projects(id,name,path,created_at) VALUES(?1,?2,?3,?4)",
                params![id, name, dir.to_string_lossy(), now()],
            )? == 0
            {
                ensure!(
                    load(&tx, &id)?
                        .messages
                        .iter()
                        .any(|m| m.role == "user" && m.client_id == key && m.text == text),
                    "Start ID already in use"
                );
                return Ok(false);
            }
            persist(&tx, &mut team)?;
            tx.commit()?;
            Ok(true)
        };
        let result = insert();
        if !matches!(result, Ok(true)) {
            let _ = std::fs::remove_dir(&dir);
        }
        if result? {
            ctx.agents.team_wake.notify_one();
            ctx.out
                .notify("team.changed", json!({"project_id":id,"seq":team.seq}));
        }
        return Ok(json!(ctx
            .store
            .get_project(&id)?
            .context("Missing project")?));
    }
    if method == "project.managed" {
        let dir = data_root(ctx)?.join("managed").join(new_id());
        let name = required(&p, "name", 100)?;
        std::fs::create_dir_all(&dir)?;
        return Ok(json!(ctx
            .store
            .create_project(name, &dir.to_string_lossy())?));
    }
    if method == "team.portfolio" {
        let mut list = vec![];
        for project in ctx.store.list_projects()? {
            let t = load(&ctx.store.conn.lock().unwrap(), &project.id)?;
            let pending = t.pending_count();
            list.push(json!({"project_id":t.project_id,"name":project.name,"bots":t.bots.iter().map(|b|json!({"id":b.id,"archived":b.archived})).collect::<Vec<_>>(),
                "goals":t.goals.iter().map(|g|json!({"id":g.id,"title":g.title,"objective":clip(g.objective.lines().next().unwrap_or_default(),100),
                    "status":g.status,"priority":g.priority,"updated_at":g.updated_at})).collect::<Vec<_>>(),"pending":pending,"ringing":t.calls.iter().any(|c|c.status=="ringing")}));
        }
        return Ok(json!(list));
    }
    let id = required(&p, "project_id", 128)?;
    if method == "team.snapshot" {
        return snapshot(ctx, &load(&ctx.store.conn.lock().unwrap(), id)?);
    }
    if method == "team.history" {
        return archive::chat(&ctx.store.conn.lock().unwrap(), id, &p);
    }
    if method == "team.goal_history" {
        return archive::goal(&ctx.store.conn.lock().unwrap(), id, &p);
    }
    if method == "team.diagnostics" {
        let task = required(&p, "task_id", 128)?;
        ensure!(
            owner(&ctx.store.conn.lock().unwrap(), task)? == id,
            tr("Access is limited to this project.", "不能查看其他项目")
        );
        return Ok(json!(ctx.store.list_messages(task)?));
    }
    let engines = ctx.agents.team_engines();
    let (t, _) = change(ctx, id, |c, t| {
        if matches!(method, "dialog.send" | "goal.create") && archive::sent(c, t, &p)? {
            return Ok(((), false));
        }
        match method {
            "team.bootstrap" => {
                let name: String =
                    c.query_row("SELECT name FROM projects WHERE id=?1", [id], |row| {
                        row.get(0)
                    })?;
                return Ok(((), t.bootstrap(&name, &engines)?));
            }
            "team.brief" => {
                ensure!(
                    p["revision"].as_u64() == Some(t.brief_revision),
                    tr(
                        "The project brief has changed. Reopen it to edit the latest version.",
                        "项目档案已更新，请重新打开后编辑"
                    )
                );
                t.set_brief(
                    p["project_brief"]
                        .as_str()
                        .context(tr("Missing project brief.", "缺少项目档案"))?,
                )?;
            }
            "team.call" => t.call(&p, &engines)?,
            "team.configure" => t.configure(&p)?,
            "team.template" => {
                let origin = option_id(&p, "source_project_id")?
                    .map(|s| load(c, &s))
                    .transpose()?;
                t.template(&p, origin, &engines)?;
            }
            "bot.create" | "bot.update" | "bot.archive" | "bot.restore" => {
                t.org(method, &p, &engines)?
            }
            "goal.create" | "dialog.send" => {
                let client = required(&p, "client_id", 128)?;
                ensure!(
                    !["schedule:", "secretary:", "welcome:", "live:"]
                        .iter()
                        .any(|prefix| client.starts_with(prefix)),
                    tr(
                        "This request ID is reserved for internal use.",
                        "该请求编号由团队内部使用"
                    )
                );
                let b = t.available(required(&p, "bot_id", 128)?)?;
                if !p["expected_bot_revision"].is_null() {
                    ensure!(
                        p["expected_bot_revision"].as_u64() == Some(b.revision),
                        tr("Team member changed.", "成员已经变更")
                    );
                }
                ensure!(
                    engines.contains(&b.engine),
                    tr(
                        "The selected CLI is disabled. Choose another runtime.",
                        "所选 CLI 未启用，请更换运行方式"
                    )
                );
                // Only explicit, local owner messages can authorize an invitation.
                // Worker output, approved handoff text and scheduled/external jobs
                // never go through this route.
                if method != "dialog.send" || !t.invite_from_chat(&p, &engines)? {
                    t.send(&p, method == "goal.create")?;
                }
            }
            "goal.update" | "goal.retry" | "goal.pause" | "goal.resume" | "goal.cancel" => {
                t.control(method, &p)?
            }
            "attempt.cancel" => {
                let a = t
                    .attempts
                    .iter_mut()
                    .find(|a| Some(a.id.as_str()) == p["attempt_id"].as_str() && a.live())
                    .context(tr("This run has ended.", "执行已结束"))?;
                ensure!(
                    a.kind == "dialog" && a.steer_attempt_id.is_none(),
                    tr(
                        "Manage active work from its goal.",
                        "请通过目标控制工作执行"
                    )
                );
                ensure!(
                    p["queued_only"] != true || a.status == "queued",
                    tr(
                        "This message has already started.",
                        "这条消息已经开始处理。"
                    )
                );
                a.stop("cancelled", tr("Conversation cancelled.", "已取消咨询"));
            }
            "decision.resolve" => t.resolve(&p)?,
            "proposal.resolve" => t.resolve_proposal(&p, &engines)?,
            "schedule.create" | "schedule.update" | "schedule.delete" => t.schedule(method, &p)?,
            _ => bail!(localized!(
                "Unsupported team operation {method}",
                "不支持的团队操作 {method}"
            )),
        }
        Ok(((), true))
    })?;
    snapshot(ctx, &t)
}
