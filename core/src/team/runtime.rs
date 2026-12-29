use super::secretary::Notice;
use super::*;
use crate::store::Message as TaskMessage;
use std::cmp::Reverse;
use std::collections::HashSet;
use std::time::Duration;

pub fn profile(ctx: &Ctx, task: &str) -> Result<Value> {
    let c = ctx.store.conn.lock().unwrap();
    let t = load(&c, &owner(&c, task)?)?;
    let a = t.active_task(task)?;
    Ok(attempt_profile(&t, a))
}

fn attempt_profile(t: &Team, a: &Attempt) -> Value {
    let mut profile = json!({"write":a.write,"tools":a.kind!="dialog"});
    if a.engine == "codex"
        && a.kind == "dialog"
        && !a.write
        && a.call
            .as_ref()
            .is_some_and(|turn| matches!(turn.mode.as_str(), "say" | "respond"))
    {
        profile["callReply"] = json!(true);
    }
    if t.can_propose(a) {
        profile["proposals"] = json!(true);
        if a.predictions {
            profile["predictions"] = json!(true);
        }
    }
    profile
}

#[test]
fn only_spoken_codex_answers_request_low_latency() {
    let t = Team::default();
    let mut a = Attempt {
        engine: "codex".into(),
        kind: "dialog".into(),
        ..Default::default()
    };
    assert!(attempt_profile(&t, &a)["callReply"].is_null());
    for mode in ["minutes", "review", "poll", "plan", "say", "respond"] {
        a.call = Some(super::live::LiveTurn {
            call_id: "room".into(),
            mode: mode.into(),
        });
        let mut expected = json!({"tools":false,"write":false});
        if matches!(mode, "say" | "respond") {
            expected["callReply"] = json!(true);
        }
        assert_eq!(attempt_profile(&t, &a), expected);
    }
    a.engine = "custom".into();
    assert!(attempt_profile(&t, &a)["callReply"].is_null());
    a.engine = "codex".into();
    a.kind = "work".into();
    assert!(attempt_profile(&t, &a)["callReply"].is_null());
}

// A prediction lives only in the open composer. Never append one to a
// message or deliver it unless its corresponding reply actually committed.
pub(crate) fn publish_prediction(ctx: &Ctx, task: &str, text: &str) {
    let text = text.trim();
    if text.is_empty() || text.chars().count() > 120 || text.chars().any(char::is_control) {
        return;
    }
    let mut params = {
        let c = ctx.store.conn.lock().unwrap();
        let Ok(team) = owner(&c, task).and_then(|id| load(&c, &id)) else {
            return;
        };
        let Some(target) = team.prediction_target(task) else {
            return;
        };
        target
    };
    params["text"] = json!(text);
    ctx.out.notify("team.prediction", params);
}

impl Team {
    pub(super) fn prediction_target(&self, task: &str) -> Option<Value> {
        let a = self
            .attempts
            .iter()
            .find(|a| a.task_id.as_deref() == Some(task))?;
        if !a.predictions
            || !self.can_propose(a)
            || a.status != "done"
            || !self.settings.enabled
            || self.available(&a.bot_id).ok()?.revision != a.bot_revision
            || a.brief_revision != self.brief_revision
            || a.org_revision != self.org_revision
            || self
                .attempts
                .iter()
                .any(|other| other.bot_id == a.bot_id && other.live())
        {
            return None;
        }
        let last = self.messages.iter().rev().find(|m| m.bot_id == a.bot_id)?;
        if last.role != "bot"
            || last.client_id != a.client_id
            || self.proposals.iter().any(|p| p.id == last.id)
        {
            return None;
        }
        Some(json!({"project_id":self.project_id, "bot_id":a.bot_id, "client_id":a.client_id}))
    }
}

pub fn scope_request(ctx: &Ctx, task: &str, p: &mut Value) -> bool {
    let c = ctx.store.conn.lock().unwrap();
    let Ok(t) = owner(&c, task).and_then(|id| load(&c, &id)) else {
        return false;
    };
    let Ok(a) = t.active_task(task) else {
        return false;
    };
    if !p.is_object() {
        return false;
    }
    p["project_id"] = json!(t.project_id);
    p["bot_id"] = json!(a.bot_id);
    p["goal_id"] = json!(a.goal_id);
    true
}

pub fn stage(ctx: &Ctx, task: &str, p: Value) -> Result<()> {
    ensure!(
        is_internal(task),
        tr("Only team tasks can use this tool.", "只允许团队执行调用")
    );
    let (team, attempt) = {
        let c = ctx.store.conn.lock().unwrap();
        let team = load(&c, &owner(&c, task)?)?;
        let attempt = team.active_task(task)?.clone();
        (team, attempt)
    };
    delivery::check_evidence(&data_root(ctx)?, &team, &attempt, &p)?;
    let mut c = ctx.store.conn.lock().unwrap();
    let tx = c.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let mut t = load(&tx, &owner(&tx, task)?)?;
    let a = t.active_task(task)?.clone();
    if a.kind == "dialog" {
        t.propose(&a, serde_json::from_value(p.clone())?)?;
    } else {
        t.apply(&a, &serde_json::from_value(p.clone())?)?;
    }
    ensure!(
        tx.execute(
            "UPDATE team_tasks SET pending=?1 WHERE task_id=?2 AND pending IS NULL",
            params![p.to_string(), task]
        )? == 1,
        tr("This run was already submitted.", "该次执行已经提交")
    );
    tx.commit()?;
    Ok(())
}

fn complete(t: &mut Team, c: &Connection, a: &Attempt, m: &TaskMessage) -> Result<()> {
    let response = m
        .parts
        .iter()
        .filter_map(|p| match p {
            Part::Text { text, .. } => Some(text.as_str()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("\n");
    let reason = m.stop_reason.as_deref().unwrap_or("unknown");
    ensure!(
        m.status == "done" && reason == "end_turn",
        "{}",
        m.parts
            .iter()
            .find_map(|p| match p {
                Part::Error { message } => Some(clip(message, 800)),
                _ => None,
            })
            .unwrap_or_else(|| localized!(
                "Run did not finish normally ({reason}).",
                "运行未正常完成（{reason}）"
            ))
    );
    let pending: Option<String> = c.query_row(
        "SELECT pending FROM team_tasks WHERE task_id=?1",
        [&m.task_id],
        |r| r.get(0),
    )?;
    if a.kind == "dialog" {
        if let Some(draft) = pending {
            return t.propose(a, serde_json::from_str(&draft)?);
        }
        ensure!(
            !response.trim().is_empty(),
            tr("No response to display.", "没有收到可显示的答复")
        );
        if let Some(turn) = &a.call {
            return t.call_reply(a, turn, &response);
        }
        t.push_message(
            &a.bot_id,
            a.goal_id.as_deref(),
            "bot",
            &response,
            &a.client_id,
        );
        if a.report() {
            t.event(None, Some(&a.bot_id), "digest", &response);
        }
        return Ok(());
    }
    let staged = pending.with_context(|| {
        // A plain-language reply cannot count as completion. Preserve only a
        // classified cause, never copy raw worker output into the owner inbox.
        if !a.write
            && ["只读", "读取权限", "无法保存", "无法写入", "read-only"]
                .iter()
                .any(|s| response.contains(s))
        {
            tr("This member has read-only access. A lead with edit access can save the files and ask this member to check them.", "当前成员只有读取权限，不能保存成果。请由有编辑权限的负责人接手制作，原成员可继续检查。")
        } else if response.contains("超限") || response.contains("过长") || response.contains("too long") {
            tr("The submission was too long. Ask the lead to shorten the summary and save the files in the workspace.", "提交的内容过长，未能交付。请让负责人精简说明，并将成果保存在工作目录中。")
        } else {
            tr("The Bot did not submit a result. Your work was saved. Check progress before retrying this item.", "成员没有提交可确认的结果。已保留当前工作，请核实进展后重试这一项。")
        }
    })?;
    let action: Action = serde_json::from_str(&staged)?;
    t.apply(a, &action)
}

pub fn finished(ctx: &Ctx, task: &str, params: &Value) {
    if let Err(e) = finish(ctx, task, params) {
        warn!(task, "team completion: {e:#}");
        ctx.agents.drop_task(task);
    }
}
fn finish(ctx: &Ctx, task: &str, params: &Value) -> Result<()> {
    let id = owner(&ctx.store.conn.lock().unwrap(), task)?;
    let history = ctx.store.list_messages(task)?;
    let message = history
        .iter()
        .find(|m| m.role == "assistant" && Some(m.id.as_str()) == params["message_id"].as_str())
        .context(tr("Run record missing.", "执行记录丢失"))?;
    let capture = (|| -> Result<Option<delivery::Manifest>> {
        if message.status != "done" || message.stop_reason.as_deref() != Some("end_turn") {
            return Ok(None);
        }
        let (team, pending) = {
            let c = ctx.store.conn.lock().unwrap();
            let raw: Option<String> = c.query_row(
                "SELECT pending FROM team_tasks WHERE task_id=?1",
                [task],
                |r| r.get(0),
            )?;
            let Some(raw) = raw else { return Ok(None) };
            let pending: Value = serde_json::from_str(&raw)?;
            if !matches!(pending["action"].as_str(), Some("deliver" | "review")) {
                return Ok(None);
            }
            (load(&c, &id)?, pending)
        };
        let a = team.active_task(task)?;
        delivery::capture(&data_root(ctx)?, &team, a, &pending)
    })();
    change(ctx, &id, |c, t| {
        let usage = spent(message, params);
        let Ok(a) = t.active_task(task).cloned() else {
            // Stopped, timed out or replaced. What it used still counts.
            let attempt = t
                .attempts
                .iter_mut()
                .find(|a| a.task_id.as_deref() == Some(task) && !a.live() && a.usage.is_null());
            let counted = attempt.filter(|_| usage.is_object());
            return Ok(((), counted.map(|a| a.usage = usage).is_some()));
        };
        let attempt = t.attempts.iter_mut().find(|v| v.id == a.id).unwrap();
        attempt.stop("done", "");
        attempt.usage = usage;
        let mut next = t.clone();
        // An approval cannot cover changed bytes. Use the normal bounded
        // rework path so the owner can resubmit without manual reassignment.
        let completed = match capture {
            Err(e) if e.is::<delivery::ReviewChanged>() => next.apply(
                &a,
                &serde_json::from_value(json!({
                    "action":"review", "approved":false, "text":e.to_string()
                }))?,
            ),
            Err(e) => Err(e),
            Ok(manifest) => complete(&mut next, c, &a, message).and_then(|()| {
                if let Some(manifest) = manifest {
                    delivery::record(&mut next, &a, manifest)?;
                }
                Ok(())
            }),
        };
        match completed {
            Ok(()) => *t = next,
            Err(e) => t.fail(&a, &e.to_string())?,
        }
        c.execute(
            "UPDATE team_tasks SET pending=NULL WHERE task_id=?1",
            [task],
        )?;
        Ok(((), true))
    })?;
    Ok(())
}

/// A failed or stopped run has no final usage, only what it reported on the way.
pub(super) fn spent(message: &TaskMessage, params: &Value) -> Value {
    let last = || {
        message.parts.iter().rev().find_map(|part| match part {
            Part::Event { kind, data } if kind == "usage.updated" => ["turnUsage", "usage"]
                .iter()
                .find_map(|key| data.get(key).filter(|value| value.is_object()))
                .cloned(),
            _ => None,
        })
    };
    message
        .usage
        .clone()
        .or_else(|| {
            params["_meta"]
                .get("usage")
                .filter(|u| u.is_object())
                .cloned()
        })
        .or_else(last)
        .unwrap_or_default()
}

impl Team {
    fn budget(&self, id: &str, bot: &Bot) -> Result<()> {
        let g = self.goal(id)?;
        ensure!(
            g.turns < self.settings.max_turns,
            tr(
                "This goal has reached its call limit.",
                "目标已达到总调用上限"
            )
        );
        let attempts = self.attempts.iter().filter(|a| {
            a.kind != "dialog" && a.goal_id.as_deref() == Some(id) && a.started_at.is_some()
        });
        ensure!(
            attempts.clone().filter(|a| a.bot_id == bot.id).count() < bot.max_turns,
            tr(
                "This Bot has reached its call limit for this goal.",
                "成员已达到该目标的调用上限"
            )
        );
        let elapsed: i64 = attempts.clone().filter_map(elapsed).sum();
        ensure!(
            elapsed < self.settings.max_minutes * 60_000,
            tr(
                "This goal has reached its total time limit.",
                "目标已达到累计运行时长上限"
            )
        );
        let tokens: u64 = attempts.map(Attempt::tokens).sum();
        ensure!(
            self.settings.max_ktokens == 0 || tokens < self.settings.max_ktokens * 1000,
            tr(
                "This goal has reached its token limit.",
                "目标已达到 token 用量上限"
            )
        );
        Ok(())
    }

    fn eligible(&self, a: &Attempt) -> bool {
        if a.status != "queued"
            || a.steer_attempt_id.is_some()
            || a.hold_for_attempt_id
                .as_ref()
                .is_some_and(|id| self.attempt(id).is_ok_and(Attempt::live))
            || self
                .attempts
                .iter()
                .any(|x| x.same_lane(a) && x.status == "running")
        {
            return false;
        }
        if a.kind == "dialog" {
            return true;
        }
        let Some(id) = &a.goal_id else { return false };
        if !self.goal(id).is_ok_and(Goal::active) {
            return false;
        }
        let Ok(w) = self.item(a.work_id.as_deref().unwrap_or("")) else {
            return false;
        };
        if !w
            .depends_on
            .iter()
            .all(|dependency| self.item(dependency).is_ok_and(|w| w.status == "accepted"))
        {
            return false;
        }
        // Only one writer or a shared set of readers per goal. The reviewer
        // holds a read lease covering its complete verification turn.
        let write = a.kind == "work"
            && !self.goal(id).is_ok_and(|g| g.read_only)
            && self.bot(&a.bot_id).is_ok_and(|b| b.write);
        !self.attempts.iter().any(|x| {
            x.status == "running"
                && x.kind != "dialog"
                && x.goal_id == a.goal_id
                && (x.write || write)
        })
    }
    pub(super) fn claim(
        &mut self,
        engines: &[String],
        workers: &HashSet<String>,
    ) -> Result<(Option<Attempt>, bool)> {
        let mut changed = self.scheduled()?;
        if !self.settings.enabled {
            return Ok((None, changed));
        }
        let timeouts: Vec<_> = self
            .attempts
            .iter()
            .filter(|a| {
                a.status == "running"
                    && elapsed(a).unwrap_or_default() >= self.settings.max_minutes * 60_000
            })
            .cloned()
            .collect();
        for a in timeouts {
            self.fail(
                &a,
                tr(
                    "Run timed out. Check the working copy before continuing.",
                    "运行超时，请核对工作副本后再继续",
                ),
            )?;
            changed = true;
        }
        if self
            .attempts
            .iter()
            .filter(|a| a.status == "running")
            .count()
            >= self.settings.concurrency
        {
            return Ok((None, changed));
        }
        // A stopped worker may still be releasing resources in its workspace.
        let closing: Vec<_> = self
            .attempts
            .iter()
            .filter(|a| {
                a.status != "running" && a.task_id.as_ref().is_some_and(|id| workers.contains(id))
            })
            .collect();
        let Some(mut a) = self
            .attempts
            .iter()
            .filter(|a| {
                self.eligible(a)
                    && !closing.iter().any(|old| {
                        old.same_lane(a)
                            || (a.goal_id.is_some()
                                && a.goal_id == old.goal_id
                                && old.kind != "dialog"
                                && a.kind != "dialog")
                    })
            })
            .min_by_key(|a| {
                Reverse(if a.kind == "dialog" {
                    4
                } else {
                    a.goal_id
                        .as_ref()
                        .and_then(|id| self.goal(id).ok())
                        .map_or(0, |g| g.priority)
                })
            })
            .cloned()
        else {
            return Ok((None, changed));
        };
        let bot = match self.available(&a.bot_id).cloned() {
            Ok(b) if engines.contains(&b.engine) => b,
            _ => {
                self.fail(
                    &a,
                    tr(
                        "This Bot is disabled or its CLI is unavailable.",
                        "执行者已停用或所选 CLI 不可用",
                    ),
                )?;
                return Ok((None, true));
            }
        };
        if let Some(wid) = &a.work_id {
            let w = self.item(wid)?.clone();
            // Re-check the current org after a pause or change of manager.
            if let Some(parent) = &w.parent_id {
                let manager = &self.item(parent)?.bot_id;
                if !self.can_assign(manager, &w.bot_id)
                    || w.reviewer_id
                        .as_ref()
                        .is_some_and(|r| !self.can_assign(manager, r))
                {
                    self.pause(
                        &w.goal_id,
                        tr(
                            "Permissions changed. Check reporting lines or update the goal.",
                            "授权已改变，请调整团队关系或更新目标范围",
                        ),
                    )?;
                    self.notify_secretary(&w.goal_id, Notice::PermissionsChanged);
                    return Ok((None, true));
                }
            }
            if let Err(e) = self.budget(&w.goal_id, &bot) {
                self.pause(&w.goal_id, &e.to_string())?;
                self.notify_secretary(&w.goal_id, Notice::RunLimit);
                return Ok((None, true));
            }
            a.write = a.kind == "work" && bot.write && !self.goal(&w.goal_id)?.read_only;
            if a.kind == "work" && w.requires_write && !a.write {
                self.pause(
                    &w.goal_id,
                    tr(
                        "This Bot can no longer save files. Reassign the work to continue.",
                        "原执行者已无法保存成果，请调整分工后再继续",
                    ),
                )?;
                self.notify_secretary(&w.goal_id, Notice::PermissionsChanged);
                return Ok((None, true));
            }
            self.goal_mut(&w.goal_id)?.turns += 1;
            self.item_mut(wid)?.status = if a.kind == "review" {
                "review"
            } else {
                "running"
            }
            .into();
            let progress = match a.kind.as_str() {
                "review" => localized!(
                    "{} is independently reviewing submission {} before delivery.",
                    "{} 正在独立复核第 {} 次提交，确认通过后再交付。",
                    bot.name,
                    w.version
                ),
                "ask" => localized!(
                    "{} is answering a team question.",
                    "{} 正在答复团队的问题。",
                    bot.name
                ),
                _ if w.rework > 0 => {
                    localized!(
                        "{} is addressing feedback for submission {}.",
                        "{} 正在按复核意见修改，准备第 {} 次提交。",
                        bot.name,
                        w.version
                    )
                }
                _ if w.parent_id.is_some() => {
                    localized!(
                        "{} is working on an assignment and will report back to the lead.",
                        "{} 正在处理分工，完成后会向负责人汇报。",
                        bot.name
                    )
                }
                _ if self
                    .work
                    .iter()
                    .any(|x| x.parent_id.as_ref() == Some(wid) && x.status == "accepted") =>
                {
                    localized!(
                        "The team submitted its work. {} is checking the results.",
                        "团队已提交结果，{} 正在核对并汇总。",
                        bot.name
                    )
                }
                _ if self.goal(&w.goal_id)?.base_goal_id.is_some() => {
                    localized!(
                        "{} is updating a copy of the previous delivery.",
                        "{} 正在上一版成果的副本中处理新要求。",
                        bot.name
                    )
                }
                _ => localized!(
                    "{} has started work on this goal.",
                    "{} 已接手，正在推进目标。",
                    bot.name
                ),
            };
            self.set_status(&w.goal_id, "running", &progress)?;
        }
        a.engine = bot.engine;
        a.bot_revision = bot.revision;
        a.brief_revision = self.brief_revision;
        a.org_revision = self.org_revision;
        a.schedule_revision = self.schedule_revision;
        a.task_id = Some(format!("team-{}", new_id()));
        a.started_at = Some(now());
        a.status = "running".into();
        if a.kind == "dialog" && a.call.is_none() && !a.report() {
            self.admit_question(&a.client_id);
        }
        *self.attempts.iter_mut().find(|x| x.id == a.id).unwrap() = a.clone();
        if let Some(wid) = &a.work_id {
            self.refresh_goal(&self.item(wid)?.goal_id.clone())?;
        }
        Ok((Some(a), true))
    }
}

fn elapsed(a: &Attempt) -> Option<i64> {
    let start = a
        .started_at
        .as_ref()?
        .parse::<chrono::DateTime<Utc>>()
        .ok()?;
    let end = a
        .finished_at
        .as_ref()
        .and_then(|at| at.parse::<chrono::DateTime<Utc>>().ok())
        .unwrap_or_else(Utc::now);
    Some((end - start).num_milliseconds().max(0))
}

fn launch(ctx: &Arc<Ctx>, t: &Team, a: &Attempt) -> Result<()> {
    let task = a
        .task_id
        .as_deref()
        .context(tr("Missing run assignment.", "执行绑定缺失"))?;
    let project = ctx
        .store
        .get_project(&t.project_id)?
        .context(tr("Project removed.", "项目已删除"))?;
    let goal = if a.kind == "dialog" {
        None
    } else {
        Some(
            t.goal(
                a.goal_id
                    .as_deref()
                    .context(tr("Invalid goal.", "无效的目标"))?,
            )?,
        )
    };
    let base = goal
        .and_then(|g| g.base_goal_id.as_deref())
        .map(|id| t.delivery_base(id))
        .transpose()?;
    let cwd = workspace::prepare(
        &data_root(ctx)?,
        &t.project_id,
        &project.path,
        goal,
        base,
        task,
    )?;
    let (_, job) = change(ctx, &t.project_id, |c, t| {
        t.active_task(task)?;
        if let Some(g) = goal {
            let curr = t.goal_mut(&g.id)?;
            ensure!(
                curr.version == g.version,
                tr("The goal changed.", "目标已更新")
            );
            curr.workspace = cwd.clone();
        }
        let prompt = t.prompt(a, &project.name)?;
        let bot = t.bot(&a.bot_id)?;
        let when = now();
        let user = new_id();
        let assistant = new_id();
        c.execute(
            "INSERT INTO tasks(id,project_id,title,created_at,updated_at) VALUES(?1,?2,?3,?4,?4)",
            params![task, t.project_id, bot.name, when],
        )?;
        c.execute(
            "INSERT INTO team_tasks(task_id,project_id,attempt_id,cwd) VALUES(?1,?2,?3,?4)",
            params![task, t.project_id, a.id, cwd],
        )?;
        let parts = json!([{"type":"text","text":prompt}]).to_string();
        c.execute(
            "INSERT INTO messages(id,task_id,role,agent,parts,status,created_at)
             VALUES(?1,?2,'user',?3,?4,'done',?5),(?6,?2,'assistant',?3,'[]','streaming',?5)",
            params![user, task, a.engine, parts, when, assistant],
        )?;
        if !bot.model.is_empty() {
            c.execute(
                "INSERT INTO agent_config(task_id,agent,config_id,value) VALUES(?1,?2,'model',?3)",
                params![task, a.engine, json!(bot.model).to_string()],
            )?;
        }
        Ok((
            Job {
                user_message_id: user,
                assistant_message_id: assistant,
            },
            true,
        ))
    })?;
    ctx.agents.send(ctx, task, &a.engine, &cwd, job);
    // An update can arrive while we are still preparing this worker.
    if a.engine == "codex" {
        ctx.agents.check_steering(task);
    }
    Ok(())
}

fn due(ctx: &Ctx) -> Result<Vec<String>> {
    let c = ctx.store.conn.lock().unwrap();
    let mut stmt = c.prepare("SELECT project_id FROM team_state WHERE active OR next_due<=?1")?;
    let rows = stmt
        .query_map([Utc::now().timestamp_millis()], |r| r.get(0))?
        .collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

fn run_project(ctx: &Arc<Ctx>, id: &str) -> Result<()> {
    let workers = ctx.agents.team_workers();
    let engines = ctx.agents.team_engines();
    let (t, next) = change(ctx, id, |_, t| t.claim(&engines, &workers))?;
    if let Some(a) = next {
        if let Err(e) = launch(ctx, &t, &a) {
            change(ctx, id, |_, t| {
                if t.attempt(&a.id)?.status != "running" {
                    return Ok(((), false));
                }
                t.fail(
                    &a,
                    &localized!("Could not start · {e:#}", "启动失败 · {e:#}"),
                )?;
                Ok(((), true))
            })?;
        }
    }
    Ok(())
}

pub fn start(ctx: &Arc<Ctx>) -> Result<()> {
    cleanup::sweep(&data_root(ctx)?);
    // A queued command hasn't run. An interrupted worker may already have made
    // changes, so its owner must verify the side effects before retrying.
    for id in due(ctx)? {
        change(ctx, &id, |c, t| {
            let interrupted: Vec<_> = t
                .attempts
                .iter()
                .filter(|a| a.status == "running")
                .cloned()
                .collect();
            for a in &interrupted {
                if let Some(task) = &a.task_id {
                    c.execute(
                        "UPDATE team_tasks SET pending=NULL WHERE task_id=?1",
                        [task],
                    )?;
                }
                t.fail(
                    a,
                    tr("The previous run stopped before the result was confirmed. Check the existing work before retrying.", "上次执行中断，结果未确认。请检查已有成果再决定是否重试。"),
                )?;
            }
            Ok(((), !interrupted.is_empty()))
        })?;
    }
    let weak = Arc::downgrade(ctx);
    let wake = Arc::clone(&ctx.agents.team_wake);
    tokio::spawn(async move {
        loop {
            // Keep the timer for scheduled work, call reminders and timeouts.
            // New messages and released worker leases trigger this same loop.
            let _ = tokio::time::timeout(Duration::from_millis(400), wake.notified()).await;
            let Some(ctx) = weak.upgrade() else { break };
            let work = tokio::task::spawn_blocking(move || -> Result<()> {
                for id in due(&ctx)? {
                    if let Err(e) = run_project(&ctx, &id) {
                        warn!("team {id}: {e:#}");
                    }
                }
                Ok(())
            })
            .await;
            if let Ok(Err(e)) = work {
                warn!("team scheduler: {e:#}");
            }
        }
    });
    Ok(())
}
