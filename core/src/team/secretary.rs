//! Local, transactional updates for the owner. These don't start model calls
//! or schedule any work, including during validation on a disposable team.
use super::*;

pub(super) enum Notice<'a> {
    Decision(&'a str),
    Delivered(Option<&'a str>),
    Interrupted(&'a str),
    ReworkLimit,
    RunLimit,
    PermissionsChanged,
}

// A provider error can contain a path, a private prompt, or arbitrary output.
// Repeat only a known cause and corrective action, never the raw diagnostic.
pub(super) fn failure_hint(reason: &str) -> &'static str {
    let reason = reason.to_ascii_lowercase();
    let contains = |phrases: &[&str]| phrases.iter().any(|s| reason.contains(s));
    if contains(&[
        "只读",
        "写入权限",
        "写权限",
        "无法保存文件",
        "read-only",
        "permission denied",
        "cannot save",
        "can’t save",
        "write access",
        "write permission",
        "cannot write",
    ]) {
        tr("This Bot can’t save files. Ask the project lead or a teammate with editing access to take over.", "成员无法保存文件。请让负责人接手制作，或改由有编辑权限的成员处理。")
    } else if contains(&[
        "运行超时",
        "上次执行中断",
        "timed out",
        "interrupted",
        "previous run stopped",
        "last run ended",
    ]) {
        tr("The last run ended before we could verify the result. Check the work so far before you retry.", "上次执行中断，未确认本次结果。请先核对已有成果，再决定是否重试。")
    } else if contains(&[
        "登录",
        "引擎连接",
        "sign in",
        "sign-in",
        "runtime connection",
        "service is unavailable",
    ]) || reason
        .split(|c: char| !c.is_ascii_alphanumeric())
        .any(|word| word == "cli")
    {
        tr("The service is unavailable. Check the Bot’s status and connection, then retry the unfinished steps.", "运行服务暂不可用，请先检查成员状态和引擎连接，再重试未完成的步骤。")
    } else if contains(&["4000", "过长", "too long"]) {
        tr("The submission was too long. Ask the lead to shorten the explanation and test results before trying again.", "提交内容过长，请让负责人精简说明，只附简短的验证依据后重试。")
    } else if contains(&[
        "工作副本",
        "交付版本",
        "上一版内容",
        "原版成果",
        "交付副本",
        "目录不能重定向",
        "working copy",
        "delivered version",
        "delivery snapshot",
        "previous version",
        "delivery copy",
        "the delivery moved",
        "original delivery",
        "the selected delivery",
        "no longer match the delivery",
    ]) {
        tr("The working copy or delivered version is unavailable. Check the saved version before recreating or overwriting anything.", "工作副本或交付版本不可用。请先核对保存的版本，不要重新制作或覆盖原件。")
    } else if contains(&[
        "结构化交付",
        "没有提交",
        "有效的工作结果",
        "did not submit",
        "valid result",
        "structured delivery",
        "usable result",
    ]) {
        tr("The team didn’t receive a usable result. Check the work so far, then retry the unfinished steps.", "没有收到有效的工作结果。请先核对已有成果，再重试未完成的步骤。")
    } else {
        tr(
            "The cause is still unclear. Check the work so far before you retry the failed step.",
            "暂时不能确认具体原因，请先核对已有成果，再决定是否重试失败步骤。",
        )
    }
}

impl Team {
    pub(super) fn notify_secretary(&mut self, id: &str, notice: Notice<'_>) {
        if !self.settings.enabled {
            return;
        }
        let Some(secretary) = self
            .bots
            .iter()
            .find(|b| b.system_role.as_deref() == Some("secretary") && !b.archived && !b.paused)
        else {
            return;
        };

        // Only repeat the owner-facing question. Internal errors, work notes
        // and evidence stay out of these short updates.
        let prefix = if matches!(notice, Notice::Delivered(_)) {
            "secretary:delivery:"
        } else {
            "secretary:"
        };
        let text = match notice {
            Notice::Decision(question) => {
                let mut summary = clip(question, 120);
                if summary != question {
                    summary.push('…');
                }
                let summary = summary.split_whitespace().collect::<Vec<_>>().join(" ");
                localized!(
                    "The team needs your decision. Open the goal to reply.\n{summary}",
                    "团队在等你决定。打开目标即可答复。\n{summary}"
                )
            }
            Notice::Delivered(summary) => {
                let Ok(goal) = self.goal(id) else { return };
                // Avoid a duplicate when the secretary delivered the work.
                if goal.owner_id == secretary.id {
                    return;
                }
                let tasks = self
                    .work
                    .iter()
                    .filter(|w| w.goal_id == id && w.parent_id.is_some() && w.status == "accepted")
                    .count();
                let mut details = Vec::new();
                if tasks > 0 {
                    details.push(if !english() {
                        format!("{tasks} 项分工均已完成。")
                    } else if tasks == 1 {
                        "The team completed one assignment.".into()
                    } else {
                        format!("The team completed all {tasks} assignments.")
                    });
                }
                if let Some(reviewer) = goal.reviewer_id.as_deref() {
                    let name = self.bot(reviewer).map_or(tr("The reviewer", "复核人"), |r| r.name.as_str());
                    details.push(localized!(
                        "{name} independently reviewed and approved the final version.",
                        "最终成果已通过独立复核（{name}）。"
                    ));
                }
                if let Some(summary) = summary {
                    if details.is_empty() {
                        summary.to_owned()
                    } else {
                        format!("{summary}\n{}", details.join(tr(" ", "")))
                    }
                } else {
                    details.insert(0, tr("The work is ready.", "成果已交付。").into());
                    details.join(tr(" ", ""))
                }
            }
            Notice::Interrupted(reason) => {
                localized!("Work interrupted. {}", "工作中断。{}", failure_hint(reason))
            }
            Notice::ReworkLimit => {
                tr("The team paused after several revisions still failed review. Check the reviewer’s feedback and decide what to change.", "多次修改后仍未通过复核，团队已暂停。请查看退回原因，确认下一步要求。").into()
            }
            Notice::RunLimit => {
                tr("The team paused after reaching the run limit. Check progress, then adjust the limit or narrow the scope.", "工作已达到运行上限，团队已暂停。请先评估进展，再调整上限或缩小范围。").into()
            }
            Notice::PermissionsChanged => {
                tr("Team responsibilities changed. Confirm who owns the goal and each assignment before resuming.", "团队分工已变，原安排无法继续。请先确认负责人和分工，再恢复目标。").into()
            }
        };
        let secretary = secretary.id.clone();
        self.push_message(
            &secretary,
            Some(id),
            "bot",
            &text,
            &format!("{prefix}{}", new_id()),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn start_goal() -> (Team, String, String) {
        let mut t = Team::default();
        t.bootstrap("交付测试", &["codex".into()]).unwrap();
        let secretary = t
            .bots
            .iter()
            .find(|b| b.system_role.as_deref() == Some("secretary"))
            .unwrap()
            .id
            .clone();
        t.send(
            &json!({
                "bot_id": t.settings.default_bot_id, "reviewer_id": secretary,
                "text": "拟定试用计划", "client_id": new_id()
            }),
            true,
        )
        .unwrap();
        let goal = t.goals[0].id.clone();
        (t, goal, secretary)
    }

    fn notices(t: &Team) -> Vec<&Message> {
        t.messages
            .iter()
            .filter(|m| m.client_id.starts_with("secretary:"))
            .collect()
    }

    fn act(t: &mut Team, value: Value) {
        let a = t
            .claim(&["codex".into()], &Default::default())
            .unwrap()
            .0
            .unwrap();
        t.attempts
            .iter_mut()
            .find(|x| x.id == a.id)
            .unwrap()
            .stop("done", "");
        t.apply(&a, &serde_json::from_value(value).unwrap())
            .unwrap();
    }

    #[test]
    fn only_confirmed_decisions_and_final_deliveries_reach_the_secretary() {
        let (mut t, goal, secretary) = start_goal();
        t.event(None, Some(&secretary), "decision", "方案待确认");

        assert!(notices(&t).is_empty());
        act(
            &mut t,
            json!({"action":"escalate","text":"是否邀请首批用户？"}),
        );
        assert_eq!(notices(&t).len(), 1);
        assert!(notices(&t)[0].text.contains("是否邀请首批用户"));
        t.resolve(&json!({"decision_id": t.decisions[0].id,"answer":"是"}))
            .unwrap();
        act(
            &mut t,
            json!({"action":"deliver","text":"原文","owner_summary":"首批邀请函已备好。","evidence":["工作记录"]}),
        );
        assert_eq!(notices(&t).len(), 1);
        act(
            &mut t,
            json!({"action":"review","text":"复核说明","approved":true}),
        );

        let notes = notices(&t);
        assert_eq!(notes.len(), 2);
        assert!(!notes[0].client_id.starts_with("secretary:delivery:"));
        assert!(notes[1].client_id.starts_with("secretary:delivery:"));
        assert!(notes.iter().all(|m| m.role == "bot"
            && m.bot_id == secretary
            && m.goal_id.as_ref() == Some(&goal)));
        assert!(notes[1]
            .text
            .contains(tr("independently reviewed and approved", "通过独立复核")));
        assert!(notes[1].text.contains("首批邀请函已备好。"));
        assert_eq!(t.goals[0].summary, "首批邀请函已备好。");
        assert_eq!(t.goals[0].result, "原文");
        assert!(!notes[1].text.contains("原文"));
        assert!(!t.attempts.iter().any(Attempt::live));
    }

    #[test]
    fn one_redacted_failure_per_stop_and_actionable_automatic_pause() {
        let (mut t, goal, _) = start_goal();
        let a = t
            .claim(&["codex".into()], &Default::default())
            .unwrap()
            .0
            .unwrap();
        t.fail(&a, "只读 private-runtime-path").unwrap();
        t.fail(&a, "duplicate").unwrap();
        let failures: Vec<_> = t
            .messages
            .iter()
            .filter(|m| m.client_id.starts_with("failure:"))
            .collect();
        assert_eq!(failures.len(), 1);
        assert_eq!(failures[0].bot_id, t.goal(&goal).unwrap().owner_id);
        assert!(failures[0].text.contains(tr("take over", "负责人接手")));
        assert!(!failures[0].text.contains("private"));
        assert!(!t.goal(&goal).unwrap().summary.contains("private"));
        assert!(!t.events.last().unwrap().text.contains("private"));
        assert_eq!(t.attempt(&a.id).unwrap().error, "只读 private-runtime-path");

        assert_eq!(notices(&t).len(), 1);
        assert!(!notices(&t)[0].text.contains("private"));

        t.settings.max_turns = 1;
        t.control("goal.retry", &json!({"goal_id":goal})).unwrap();
        assert!(t
            .claim(&["codex".into()], &Default::default())
            .unwrap()
            .0
            .is_none());

        assert_eq!(notices(&t).len(), 2);
        assert!(notices(&t)[1].text.contains(tr("run limit", "运行上限")));
    }

    #[test]
    fn ignore_dialog_errors_manual_pauses_and_unavailable_secretaries() {
        let (mut t, goal, secretary) = start_goal();
        t.send(
            &json!({"bot_id":secretary, "goal_id":goal, "text":"进展如何", "client_id":new_id()}),
            false,
        )
        .unwrap();
        let a = t
            .claim(&["codex".into()], &Default::default())
            .unwrap()
            .0
            .unwrap();
        assert_eq!(a.kind, "dialog");
        t.fail(&a, "private").unwrap();

        t.control("goal.pause", &json!({"goal_id":goal})).unwrap();

        assert!(notices(&t).is_empty());
        t.control("goal.resume", &json!({"goal_id":goal})).unwrap();
        t.bots
            .iter_mut()
            .find(|b| b.id == secretary)
            .unwrap()
            .paused = true;
        act(&mut t, json!({"action":"escalate","text":"需要确认"}));
        assert!(notices(&t).is_empty());
    }
}
