//! The only paths that create work are explicit assignments and validated delegation.
//! Asking a question never transfers ownership. A parent is woken only after acceptance.
use super::secretary::Notice;
use super::*;

impl Team {
    pub fn send(&mut self, p: &Value, assign: bool) -> Result<()> {
        if !assign && (!p["steer_attempt_id"].is_null() || !p["hold_for_attempt_id"].is_null()) {
            return self.follow_up(p);
        }
        self.send_request(p, assign, true)
    }

    pub(super) fn send_request(&mut self, p: &Value, assign: bool, echo: bool) -> Result<()> {
        let client = required(p, "client_id", 128)?;
        let request = required(p, "text", 16000)?;
        let actor = required(p, "bot_id", 128)?;
        if let Some(old) = self
            .messages
            .iter()
            .find(|m| m.role == "user" && m.client_id == client)
        {
            ensure!(
                old.bot_id == actor
                    && old.text == request
                    && self.goals.iter().any(|g| g.client_id == client) == assign
                    && (assign || old.goal_id == option_id(p, "goal_id")?),
                tr("This request ID has already been used.", "该请求编号已使用")
            );
            return Ok(());
        }
        ensure!(
            self.settings.enabled,
            tr("Enable the team first.", "请先启用团队")
        );
        self.available(actor)?;
        ensure!(
            self.attempts.iter().filter(|a| a.live()).count() < 200,
            tr("Too many items in the queue.", "排队工作过多")
        );
        if !assign {
            let context = option_id(p, "goal_id")?;
            if let Some(id) = &context {
                self.goal(id)?;
            }
            self.push_message(actor, context.as_deref(), "user", request, client);
            self.queue(Attempt {
                kind: "dialog".into(),
                bot_id: actor.into(),
                client_id: client.into(),
                instruction: request.into(),
                goal_id: context,
                predictions: p["predictions"] == true && !client.starts_with("external:"),
                ..Default::default()
            });
            return Ok(());
        }
        let id = new_id();
        let reviewer = option_id(p, "reviewer_id")?;
        // Proposals pin the base, including an explicit null for a fresh start.
        let base_goal_id = if client.starts_with("external:") || client.starts_with("schedule:") {
            ensure!(
                p["base_goal_id"].is_null(),
                tr(
                    "Only local projects can select a previous delivery.",
                    "仅本机项目可以选择交付版本"
                )
            );
            None
        } else if p.get("base_goal_id").is_some() {
            option_id(p, "base_goal_id")?
        } else {
            self.default_base().map(|g| g.id.clone())
        };
        if let Some(base) = &base_goal_id {
            ensure!(
                !self.delivery_base(base)?.read_only,
                tr(
                    "Continue from the delivery used for the read-only check.",
                    "请从只读检查所依据的交付版本继续"
                )
            );
        }
        let read_only = match p.get("read_only") {
            Some(value) if !value.is_null() => value.as_bool().context(tr(
                "Confirm whether this goal can edit files.",
                "请确认目标的编辑范围",
            ))?,
            _ => false,
        };
        let title = p["title"]
            .as_str()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(request)
            .lines()
            .next()
            .unwrap_or(request);
        let goal = Goal {
            id: id.clone(),
            owner_id: actor.to_owned(),
            title: clip(title, 80),
            objective: request.to_owned(),
            created_at: now(),
            updated_at: now(),
            status: "queued".into(),
            summary: tr("Waiting for the lead", "等待负责人接单").into(),
            version: 1,
            priority: priority(p)?.unwrap_or(1),
            reviewer_id: reviewer.clone(),
            source_revision: self.source_revision,
            read_only,
            base_goal_id,
            client_id: client.into(),
            ..Default::default()
        };
        self.goals.push(goal);
        self.work_for(&id, actor, reviewer, None, request, vec![])?;
        if echo {
            self.push_message(actor, Some(&id), "user", request, client);
        }
        self.event(Some(&id), Some(actor), "created", request);
        Ok(())
    }

    fn close_pending(&mut self, id: &str, reason: &str) {
        for d in self
            .decisions
            .iter_mut()
            .filter(|d| d.goal_id == id && d.status == "open")
        {
            d.status = "cancelled".into();
        }
        for a in self
            .attempts
            .iter_mut()
            .filter(|a| a.goal_id.as_deref() == Some(id) && (a.live() || a.status == "failed"))
        {
            if a.status == "failed" {
                a.superseded_at.get_or_insert_with(now);
            } else {
                a.stop("cancelled", reason);
            }
        }
        for w in self.work.iter_mut().filter(|w| w.goal_id == id) {
            w.status = "cancelled".into();
        }
    }

    pub fn pause(&mut self, id: &str, why: &str) -> Result<()> {
        ensure!(
            !self.goal(id)?.closed(),
            tr("This goal is closed.", "目标已经结束")
        );
        self.set_status(id, "paused", why)?;
        // Preserve queued jobs. A stopped attempt may only run again after an explicit resume.
        for a in self.attempts.iter_mut().filter(|a| {
            a.goal_id.as_deref() == Some(id) && a.status == "running" && a.kind != "dialog"
        }) {
            a.stop("failed", why);
            if let Some(item) = self
                .work
                .iter_mut()
                .find(|w| Some(&w.id) == a.work_id.as_ref())
            {
                item.status = "waiting".into();
            }
        }
        self.event(Some(id), None, "paused", why);
        Ok(())
    }

    pub fn control(&mut self, method: &str, p: &Value) -> Result<()> {
        let id = required(p, "goal_id", 128)?;
        let g = self.goal(id)?.clone();
        ensure!(!g.closed(), tr("This goal is closed.", "该目标已经结束"));
        match method {
            "goal.pause" => self.pause(
                id,
                tr(
                    "You paused this goal. Check what has changed before resuming.",
                    "用户已暂停，恢复前请核对已产生的效果",
                ),
            )?,
            "goal.cancel" => {
                self.close_pending(id, tr("Goal cancelled", "目标取消"));
                self.set_status(
                    id,
                    "cancelled",
                    tr(
                        "Goal cancelled. Changes already made remain in place.",
                        "目标已取消，已产生的效果不会自动撤回",
                    ),
                )?;
                self.event(
                    Some(id),
                    None,
                    "cancelled",
                    tr("You cancelled this goal.", "用户已取消目标"),
                );
            }
            "goal.retry" | "goal.resume" => {
                ensure!(
                    self.settings.enabled && matches!(g.status.as_str(), "paused" | "failed"),
                    tr(
                        "Only paused or failed goals can resume.",
                        "只能恢复已暂停或失败的目标"
                    )
                );
                self.available(&g.owner_id)?;
                // One failed branch must not replay successful sibling branches.
                let mut retry = vec![];
                for a in self.attempts.iter_mut().filter(|a| {
                    a.goal_id.as_deref() == Some(id)
                        && a.kind != "dialog"
                        && a.status == "failed"
                        && a.superseded_at.is_none()
                }) {
                    retry.push(a.clone());
                    a.superseded_at.get_or_insert_with(now);
                }
                for a in retry {
                    self.available(&a.bot_id)?;
                    self.queue(a);
                }
                self.set_status(id, "queued", tr("Ready to resume", "已确认恢复"))?;
                self.refresh_goal(id)?;
                self.event(
                    Some(id),
                    None,
                    "resumed",
                    tr("You approved resuming the goal.", "用户已确认恢复"),
                );
            }
            "goal.update" => {
                if let Some(value) = priority(p)? {
                    self.goal_mut(id)?.priority = value;
                }
                let owner = option_id(p, "owner_id")?.unwrap_or(g.owner_id.clone());
                if !p["text"].is_null() || owner != g.owner_id {
                    ensure!(
                        self.settings.enabled,
                        tr("Enable the team first.", "请先启用团队")
                    );
                    self.available(&owner)?;
                    let text = if p["text"].is_null() {
                        g.objective.as_str()
                    } else {
                        required(p, "text", 16000)?
                    };
                    self.close_pending(id, tr("Goal version changed", "目标版本变更"));
                    let curr = self.goal_mut(id)?;
                    curr.owner_id = owner.clone();
                    curr.objective = text.into();
                    curr.version += 1;
                    self.work_for(id, &owner, g.reviewer_id, None, text, vec![])?;
                    self.set_status(
                        id,
                        "queued",
                        tr("Reassigned with the updated scope", "已按新范围重新派发"),
                    )?;
                    self.push_message(&owner, Some(id), "user", text, "");
                    self.event(Some(id), Some(&owner), "revised", text);
                }
            }
            _ => bail!(tr("Unknown goal action.", "未知目标操作")),
        }
        Ok(())
    }

    pub fn resolve(&mut self, p: &Value) -> Result<()> {
        let id = required(p, "decision_id", 128)?;
        let answer = required(p, "answer", 16000)?;
        let d = self
            .decisions
            .iter()
            .find(|d| d.id == id && d.status == "open")
            .context(tr(
                "This question has been answered or expired.",
                "此问题已处理或已失效",
            ))?
            .clone();
        let g = self.goal(&d.goal_id)?.clone();
        ensure!(
            g.active() && self.settings.enabled,
            tr("Resume the goal first.", "请先恢复目标")
        );
        let mut a = self.attempt(&d.attempt_id)?.clone();
        let original = self.item(
            a.work_id
                .as_deref()
                .context(tr("Missing work item.", "缺少工作项"))?,
        )?;
        ensure!(
            a.work_version == original.version,
            tr(
                "This question refers to an earlier version.",
                "旧版本问题已失效"
            )
        );
        self.available(&a.bot_id)?;
        let d = self.decisions.iter_mut().find(|x| x.id == id).unwrap();
        d.answer = Some(answer.into());
        d.status = "answered".into();
        a.instruction = localized!(
            "The owner answered “{}” with “{}”. Continue using that decision.",
            "用户回答「{}」：{}。据此继续。",
            d.question,
            answer
        );
        self.push_message(&g.owner_id, Some(&g.id), "user", answer, "");
        self.queue(a);
        self.event(Some(&g.id), None, "answered", answer);
        self.set_status(
            &g.id,
            "queued",
            tr(
                "Decision received. Waiting to resume.",
                "已收到决定，等待继续执行",
            ),
        )
    }

    pub fn refresh_goal(&mut self, id: &str) -> Result<()> {
        if !self.goal(id)?.active() {
            return Ok(());
        }
        let status = if self
            .decisions
            .iter()
            .any(|d| d.goal_id == id && d.status == "open")
        {
            "waiting"
        } else if self.attempts.iter().any(|a| {
            a.goal_id.as_deref() == Some(id) && a.kind != "dialog" && a.status == "running"
        }) {
            "running"
        } else {
            "queued"
        };
        let g = self.goal_mut(id)?;
        g.status = status.into();
        g.updated_at = now();
        Ok(())
    }

    pub fn fail(&mut self, a: &Attempt, reason: &str) -> Result<()> {
        let attempt = self
            .attempts
            .iter_mut()
            .find(|v| v.id == a.id)
            .context(tr("Missing run record.", "缺少执行记录"))?;
        // A late second callback, including a fenced sibling on restart, must
        // not replace the original diagnostic or the original finish time.
        if attempt.status == "failed" || attempt.superseded_at.is_some() {
            return Ok(());
        }
        attempt.stop("failed", reason);
        if a.call.is_some() {
            return Ok(());
        }
        let public_reason = secretary::failure_hint(reason);
        if let Some(wid) = &a.work_id {
            let w = self.item_mut(wid)?;
            w.status = "failed".into();
            let gid = w.goal_id.clone();
            // Several workers can be interrupted together. Announce only the
            // first failure until an explicit resume or change of scope.
            if self.goal(&gid)?.status != "failed" {
                let owner = self.goal(&gid)?.owner_id.clone();
                self.push_message(
                    &owner,
                    Some(&gid),
                    "system",
                    &localized!(
                        "Work interrupted. {public_reason}",
                        "工作中断。{public_reason}"
                    ),
                    &format!("failure:{}", a.id),
                );
                if !self
                    .bot(&owner)
                    .is_ok_and(|b| b.system_role.as_deref() == Some("secretary"))
                {
                    self.notify_secretary(&gid, Notice::Interrupted(reason));
                }
            }
            self.set_status(&gid, "failed", public_reason)?;
            // Fence sibling workers while the goal waits for an operator.
            for other in self.attempts.iter_mut().filter(|o| {
                o.status == "running" && o.kind != "dialog" && o.goal_id.as_ref() == Some(&gid)
            }) {
                other.stop(
                    "failed",
                    tr(
                        "Another item in this goal failed. Check the work before continuing.",
                        "同一目标的其他工作失败，需确认后继续",
                    ),
                );
                if let Some(item) = self
                    .work
                    .iter_mut()
                    .find(|w| Some(&w.id) == other.work_id.as_ref())
                {
                    item.status = "waiting".into();
                }
            }
        } else {
            self.push_message(
                &a.bot_id,
                a.goal_id.as_deref(),
                "system",
                if a.engine == "codex" && !a.report() {
                    let error = reason.to_ascii_lowercase();
                    if [
                        "401",
                        "unauthorized",
                        "login",
                        "sign in",
                        "authentication",
                        "登录",
                        "refresh_token",
                    ]
                    .iter()
                    .any(|s| error.contains(s))
                    {
                        tr(
                            "Sign in to reconnect your account and retry.",
                            "请重新登录，再重发消息。",
                        )
                    } else {
                        tr(
                            "No reply received. Check your connection and try again.",
                            "没有收到回复，请检查网络连接后重试。",
                        )
                    }
                } else {
                    reason
                },
                &a.client_id,
            );
        }
        self.event(
            a.goal_id.as_deref(),
            Some(&a.bot_id),
            "failed",
            public_reason,
        );
        Ok(())
    }
}
fn priority(p: &Value) -> Result<Option<u8>> {
    if p["priority"].is_null() {
        return Ok(None);
    }
    Ok(Some(
        p["priority"]
            .as_u64()
            .filter(|&v| v <= 3)
            .context(tr("Choose a priority from 0 to 3.", "优先级须为 0 到 3"))? as u8,
    ))
}
