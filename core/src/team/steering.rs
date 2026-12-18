//! An owner correction belongs to one specific attempt. Queue and acknowledge it
//! separately from the active attempt, so late data cannot start a second job.
use super::*;

impl Attempt {
    pub(super) fn same_lane(&self, other: &Self) -> bool {
        // Worker leases and read-only chats have separate ephemeral workspaces.
        // Keep each contact's private chat and call ordered independently.
        self.bot_id == other.bot_id
            && (self.kind == "dialog") == (other.kind == "dialog")
            && self.call.is_some() == other.call.is_some()
    }
}

impl Team {
    // A queued message is durable but only visible in the queue. When its
    // turn starts, place it below any reply that arrived while it waited.
    pub(super) fn admit_question(&mut self, client: &str) {
        if let Some(index) = self
            .messages
            .iter()
            .rposition(|m| m.role == "user" && m.client_id == client)
        {
            if index + 1 < self.messages.len() {
                let mut m = self.messages.remove(index);
                m.created_at = now();
                self.messages.push(m);
            }
        }
    }

    pub(super) fn follow_up(&mut self, p: &Value) -> Result<()> {
        let client = required(p, "client_id", 128)?;
        let actor = required(p, "bot_id", 128)?;
        let question = required(p, "text", 16000)?;
        let goal = option_id(p, "goal_id")?;
        let steer = option_id(p, "steer_attempt_id")?;
        let hold = option_id(p, "hold_for_attempt_id")?;
        let invalid = tr(
            "This turn has changed. Review the message and send again.",
            "当前轮次已变化，请核对消息后重新发送。",
        );
        ensure!(
            steer.is_some() != hold.is_some() && !client.starts_with("external:"),
            invalid
        );
        let existing = self.attempts.iter().find(|a| a.client_id == client);
        if let Some(a) = existing {
            ensure!(
                a.kind == "dialog"
                    && a.call.is_none()
                    && a.bot_id == actor
                    && a.instruction == question
                    && a.goal_id == goal,
                invalid
            );
            if a.steer_attempt_id == steer && a.hold_for_attempt_id == hold {
                return Ok(());
            }
            // Promotion reuses the exact original request and private recipient.
            ensure!(
                steer.is_some() && a.status == "queued" && a.steer_attempt_id.is_none(),
                invalid
            );
        } else {
            ensure!(
                !self.messages.iter().any(|m| m.client_id == client),
                invalid
            );
        }
        let target_id = steer.as_ref().or(hold.as_ref()).context(invalid)?;
        let target = self.attempt(target_id)?;
        ensure!(
            target.bot_id == actor
                && target.call.is_none()
                && !target.report()
                && !self.external(target)
                && target.client_id != client,
            invalid
        );
        if steer.is_some() {
            ensure!(
                target.status == "running"
                    && target.goal_id == goal
                    && (target.kind == "dialog"
                        || (target.kind == "work" && goal.is_some() && target.engine == "codex")),
                invalid
            );
            self.active_task(target.task_id.as_deref().context(invalid)?)?;
        } else {
            ensure!(target.live() && target.steer_attempt_id.is_none(), invalid);
        }
        let restart = steer.is_some() && target.engine != "codex";
        self.send_request(p, false, true)?;
        let a = self
            .attempts
            .iter_mut()
            .find(|a| a.client_id == client)
            .context(invalid)?;
        a.steer_attempt_id = steer;
        a.hold_for_attempt_id = hold;
        if restart {
            self.steer_result(client, false)?;
        }
        Ok(())
    }

    fn steer_result(&mut self, client: &str, accepted: bool) -> Result<()> {
        let Some(i) = self.attempts.iter().position(|a| {
            a.client_id == client && a.status == "queued" && a.steer_attempt_id.is_some()
        }) else {
            return Ok(());
        };
        let id = self.attempts[i].steer_attempt_id.clone().unwrap();
        let Some(j) = self
            .attempts
            .iter()
            .position(|a| a.id == id && a.status == "running")
        else {
            return Ok(());
        };
        if accepted {
            self.admit_question(client);
            self.attempts[i].stop("done", "");
        } else if self.attempts[j].kind == "dialog" {
            // Only a tool-free private answer may be restarted. The superseded
            // question remains in history; the correction becomes the new turn.
            self.attempts[j].stop(
                "cancelled",
                tr("Updated by the owner.", "已按补充说明重新答复。"),
            );
            self.attempts[j].superseded_at = Some(now());
            self.attempts[i].steer_attempt_id = None;
            let redo = self.attempts.remove(i);
            let pos = self.attempts.iter().position(|a| a.id == id).unwrap();
            self.attempts.insert(pos + 1, redo);
        } else {
            self.steer_missed(i);
        }
        Ok(())
    }

    fn steer_missed(&mut self, i: usize) {
        let a = &mut self.attempts[i];
        let error = tr(
            "The active turn did not confirm this update. Check progress before retrying.",
            "当前轮次未确认收到这条补充，请核对进度后再发送。",
        );
        a.stop("failed", error);
        let (actor, goal, client) = (a.bot_id.clone(), a.goal_id.clone(), a.client_id.clone());
        self.push_message(&actor, goal.as_deref(), "system", error, &client);
    }

    // An ended or interrupted turn must not strand its updates, nor can a work
    // update be silently converted into a private chat after restart.
    pub(super) fn reconcile_steers(&mut self) {
        for i in 0..self.attempts.len() {
            let a = &self.attempts[i];
            if a.status != "queued" {
                continue;
            }
            let Some(id) = &a.steer_attempt_id else {
                continue;
            };
            if self.attempt(id).is_ok_and(|a| a.status == "running") {
                continue;
            }
            if self
                .attempt(id)
                .is_ok_and(|a| a.kind == "dialog" && a.status == "done")
            {
                self.attempts[i].steer_attempt_id = None;
            } else {
                self.steer_missed(i);
            }
        }
    }
}

pub(crate) fn next_steer(ctx: &Ctx, task: &str) -> Result<Option<(String, String)>> {
    let c = ctx.store.conn.lock().unwrap();
    let t = load(&c, &owner(&c, task)?)?;
    let target = t.active_task(task)?;
    let Some(a) = t
        .attempts
        .iter()
        .find(|a| a.status == "queued" && a.steer_attempt_id.as_deref() == Some(&target.id))
    else {
        return Ok(None);
    };
    let pending: bool = c.query_row(
        "SELECT pending IS NOT NULL FROM team_tasks WHERE task_id=?1",
        [task],
        |row| row.get(0),
    )?;
    // Never steer an already staged proposal or delivery.
    Ok(Some((
        a.client_id.clone(),
        if pending {
            String::new()
        } else {
            a.instruction.clone()
        },
    )))
}

pub(crate) fn finish_steer(ctx: &Ctx, task: &str, client: &str, accepted: bool) -> Result<()> {
    let project = owner(&ctx.store.conn.lock().unwrap(), task)?;
    change(ctx, &project, |_, t| {
        let Ok(target) = t.active_task(task) else {
            return Ok(((), false));
        };
        if !t.attempts.iter().any(|a| {
            a.client_id == client
                && a.steer_attempt_id.as_deref() == Some(&target.id)
                && a.status == "queued"
        }) {
            return Ok(((), false));
        }
        t.steer_result(client, accepted)?;
        Ok(((), true))
    })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn project() -> Team {
        let mut t = Team {
            project_id: new_id(),
            ..Default::default()
        };
        t.template(
            &json!({"template":"engineering","engine":"codex"}),
            None,
            &["codex".into()],
        )
        .unwrap();
        t
    }
    fn next(t: &mut Team) -> Option<Attempt> {
        t.claim(&["codex".into()], &Default::default()).unwrap().0
    }
    fn ask(t: &mut Team) -> Attempt {
        t.send(
            &json!({"bot_id":t.bots[0].id,"client_id":"question","text":"Summarize the report."}),
            false,
        )
        .unwrap();
        next(t).unwrap()
    }

    #[test]
    fn pending_owner_input_is_hidden_until_its_turn_and_a_promotion_never_duplicates_it() {
        let mut t = project();
        let a = ask(&mut t);
        let queued = json!({"client_id":"queued","bot_id":a.bot_id,"hold_for_attempt_id":a.id,"text":"only include risks"});
        t.send(&queued, false).unwrap();
        assert!(next(&mut t).is_none());
        assert!(!t
            .prompt(&a, "sample")
            .unwrap()
            .contains("only include risks"));
        let promote = json!({"client_id":"queued","bot_id":a.bot_id,"steer_attempt_id":a.id,"text":"only include risks"});
        t.send(&promote, false).unwrap();
        t.send(&promote, false).unwrap();
        assert!(next(&mut t).is_none());
        assert!(!t
            .prompt(&a, "sample")
            .unwrap()
            .contains("only include risks"));
        t.steer_result("queued", true).unwrap();
        t.send(&promote, false).unwrap();
        assert_eq!(t.attempts.len(), 2);
        assert_eq!(t.messages.len(), 2);
        assert_eq!(t.attempts[1].status, "done");
        t.attempts[0].stop("done", "");
        t.reconcile_steers();
        assert!(next(&mut t).is_none());
    }

    #[test]
    fn held_turns_receive_the_preceding_answer_even_if_it_arrived_late() {
        let mut t = project();
        let a = ask(&mut t);
        for (id, text) in [("held", "elaborate"), ("later", "hidden")] {
            t.send(
                &json!({"client_id":id,"bot_id":a.bot_id,"hold_for_attempt_id":a.id,"text":text}),
                false,
            )
            .unwrap();
        }
        t.attempts[0].stop("done", "");
        t.push_message(&a.bot_id, None, "bot", "the first reply", &a.client_id);
        let held = next(&mut t).unwrap();
        assert_eq!(held.client_id, "held");
        assert_eq!(t.messages.last().unwrap().client_id, "held");
        assert_eq!(t.messages[t.messages.len() - 2].text, "the first reply");
        let prompt = t.prompt(&held, "sample").unwrap();
        assert!(prompt.contains("the first reply") && !prompt.contains("hidden"));
        assert!(next(&mut t).is_none());
    }

    #[test]
    fn unavailable_native_steering_restarts_only_private_replies_and_preserves_context() {
        let mut t = project();
        let a = ask(&mut t);
        t.send(
            &json!({"client_id":"later","bot_id":a.bot_id,"text":"scheduled question"}),
            false,
        )
        .unwrap();
        t.send(&json!({"client_id":"steer","bot_id":a.bot_id,"steer_attempt_id":a.id,"text":"keep it short"}),false).unwrap();
        t.steer_result("steer", false).unwrap();
        t.reconcile_steers();
        assert!(t.active_task(a.task_id.as_deref().unwrap()).is_err());
        let next = next(&mut t).unwrap();
        assert_eq!(next.client_id, "steer");
        let prompt = t.prompt(&next, "sample").unwrap();
        assert!(prompt.contains("Summarize the report.") && prompt.contains("keep it short"));
        assert!(!prompt.contains("scheduled question"));
    }

    #[test]
    fn an_explicit_work_update_requires_exact_scope_and_will_never_restart_a_worker() {
        let mut t = project();
        t.send(
            &json!({"bot_id":t.bots[0].id,"client_id":"goal","text":"Build the report"}),
            true,
        )
        .unwrap();
        let work = next(&mut t).unwrap();
        let mut p = json!({"client_id":"steer","bot_id":work.bot_id,"steer_attempt_id":work.id,"text":"include sources"});
        assert!(t.send(&p, false).is_err());
        p["goal_id"] = json!(work.goal_id);
        p["bot_id"] = json!(t.bots[1].id);
        assert!(t.send(&p, false).is_err());
        p["bot_id"] = json!(work.bot_id);
        p["client_id"] = json!("external:attempt");
        assert!(t.send(&p, false).is_err());
        p["client_id"] = json!("steer");
        t.send(&p, false).unwrap();
        t.steer_result("steer", false).unwrap();
        assert_eq!(t.attempts[0].status, "running");
        assert_eq!(t.attempts[1].status, "failed");
        assert!(next(&mut t).is_none());
        assert!(t.active_task(work.task_id.as_deref().unwrap()).is_ok());
    }

    #[test]
    fn a_busy_member_can_answer_privately_or_in_a_call_without_opening_a_second_writer() {
        let mut t = project();
        let bot = t.bots[0].id.clone();
        for key in ["A", "B"] {
            t.send(&json!({"bot_id":bot,"client_id":key,"text":"Build"}), true)
                .unwrap();
        }
        let work = next(&mut t).unwrap();
        assert!(next(&mut t).is_none());
        t.send(&json!({"client_id":"held","bot_id":bot,"hold_for_attempt_id":work.id,"text":"after work"}),false).unwrap();
        assert!(next(&mut t).is_none());
        let chat = ask(&mut t);
        assert_eq!(chat.kind, "dialog");
        assert!(!chat.write);
        assert!(!t.prompt(&chat, "sample").unwrap().contains("after work"));
        let engines = vec!["codex".into()];
        t.call(
            &json!({"op":"start","call_id":"room","members":[bot],"topic":"planning"}),
            &engines,
        )
        .unwrap();
        t.call(
            &json!({"op":"say","call_id":"room","client_id":"say","bot_id":bot,"text":"say hello"}),
            &engines,
        )
        .unwrap();
        assert!(next(&mut t).is_none()); // honor the existing project limit
        t.settings.concurrency = 3;
        let reply = next(&mut t).unwrap();
        assert!(reply.call.is_some() && !reply.write);
        assert!(t.active_task(work.task_id.as_deref().unwrap()).is_ok());
    }
}
