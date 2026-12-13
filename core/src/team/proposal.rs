//! A dialog can stage a draft, never a mutation. The desktop only returns the
//! ID and the user's choice. Execution reuses the ordinary goal and org paths.
use super::*;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum Draft {
    Goal {
        text: String,
        title: String,
        objective: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        reviewer_id: Option<String>,
        #[serde(default)]
        read_only: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        base_goal_id: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        project_brief: Option<String>,
    },
    Team {
        text: String,
        changes: Vec<Change>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        project_brief: Option<String>,
    },
    Brief {
        text: String,
        project_brief: String,
    },
    Schedule {
        text: String,
        schedule: ScheduleChange,
    },
}

impl Draft {
    fn project_brief(&self) -> Option<&str> {
        match self {
            Self::Brief { project_brief, .. } => Some(project_brief),
            Self::Team { project_brief, .. } | Self::Goal { project_brief, .. } => {
                project_brief.as_deref()
            }
            Self::Schedule { .. } => None,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    op: String,
    bot_id: Option<String>,
    name: Option<String>,
    role: Option<String>,
    brief: Option<String>,
    manager_id: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Proposal {
    // Also the ID of the bot reply, so the card stays in the transcript.
    pub id: String,
    pub bot_id: String,
    pub status: String,
    pub goal_id: Option<String>,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub schedule_preview: Option<Schedule>,
    #[serde(flatten)]
    pub draft: Draft,
}

impl Team {
    // A proposal may nominate a downstream reviewer (e.g. CTO -> PM -> QA).
    // This never grants the proposer authority to assign them production work.
    pub(super) fn can_review_goal(&self, owner: &str, id: &str) -> bool {
        owner != id
            && self.available(id).is_ok()
            && (self.in_branch(owner, id) || self.can_assign(owner, id))
    }

    pub(super) fn set_brief(&mut self, value: &str) -> Result<()> {
        let next = value.trim();
        bounded(next, 8000)?;
        if self.project_brief == next {
            return Ok(());
        }
        self.project_brief = next.to_owned();
        self.brief_revision += 1;
        for p in &mut self.proposals {
            if p.status == "pending" && p.draft.project_brief().is_some() {
                p.status = "outdated".into();
            }
        }
        self.event(
            None,
            None,
            "brief",
            tr("Project brief updated", "项目档案已更新"),
        );
        Ok(())
    }

    pub(super) fn pending_count(&self) -> usize {
        self.decisions.iter().filter(|d| d.status == "open").count()
            + self
                .proposals
                .iter()
                .filter(|p| p.status == "pending")
                .count()
    }

    pub(super) fn external(&self, a: &Attempt) -> bool {
        a.client_id.starts_with("external:")
            || a.goal_id.as_ref().is_some_and(|id| {
                self.goal(id)
                    .is_ok_and(|g| g.client_id.starts_with("external:"))
            })
    }

    pub(super) fn can_propose(&self, a: &Attempt) -> bool {
        a.kind == "dialog" && a.engine == "codex" && !a.report() && !self.external(a)
    }

    pub(super) fn leads(&self, actor: &str) -> bool {
        self.bot(actor)
            .is_ok_and(|b| b.manager_id.is_none() && b.system_role.as_deref() != Some("secretary"))
            || self
                .bots
                .iter()
                .any(|b| !b.archived && b.manager_id.as_deref() == Some(actor))
    }

    pub(super) fn in_branch(&self, actor: &str, id: &str) -> bool {
        let mut cursor = Some(id);
        while let Some(id) = cursor {
            if id == actor {
                return true;
            }
            cursor = self.bot(id).ok().and_then(|b| b.manager_id.as_deref());
        }
        false
    }

    // Validate scope against the original tree, even for a multi-person edit.
    fn apply_changes(&mut self, actor: &str, changes: &[Change], engines: &[String]) -> Result<()> {
        ensure!(
            self.leads(actor),
            tr(
                "Ask a team lead to propose changes.",
                "请向团队负责人提出调整"
            )
        );
        ensure!(
            (1..=8).contains(&changes.len()),
            tr(
                "You can change 1 to 8 members at a time.",
                "一次可调整 1 至 8 位成员"
            )
        );
        let mut seen = HashSet::new();
        for edit in changes {
            match (edit.op.as_str(), edit.bot_id.as_deref()) {
                ("create", None) => ensure!(
                    edit.name.is_some()
                        && edit.role.is_some()
                        && edit.brief.is_some()
                        && edit.manager_id.is_some(),
                    tr(
                        "Specify a name, role, responsibilities and manager for the new member.",
                        "请提供新成员的名字、岗位、职责和上级"
                    )
                ),
                ("update", Some(id)) => {
                    ensure!(
                        seen.insert(id),
                        tr(
                            "Combine changes for the same member.",
                            "请合并对同一成员的调整"
                        )
                    );
                    ensure!(
                        self.in_branch(actor, id),
                        tr(
                            "You can only change your own team.",
                            "只能调整自己负责的团队"
                        )
                    );
                    let bot = self.bot(id)?;
                    ensure!(
                        id != actor || edit.manager_id.is_none(),
                        tr(
                            "A lead cannot change their own manager.",
                            "负责人不能调整自己的上级"
                        )
                    );
                    ensure!(
                        edit.name.as_ref().is_some_and(|n| n.trim() != bot.name)
                            || edit.role.as_ref().is_some_and(|r| r.trim() != bot.role)
                            || edit.brief.as_ref().is_some_and(|b| b.trim() != bot.brief)
                            || edit
                                .manager_id
                                .as_deref()
                                .is_some_and(|m| m != bot.manager_id.as_deref().unwrap_or("owner")),
                        tr("Member settings are unchanged.", "成员设置没有变化")
                    );
                }
                _ => bail!(tr(
                    "Use create for new members and update with bot_id for existing members.",
                    "新增成员使用 create，调整已有成员使用 update 和 bot_id"
                )),
            }
            if let Some(manager) = &edit.manager_id {
                if manager == "owner" {
                    ensure!(
                        self.bot(actor)?.manager_id.is_none(),
                        tr(
                            "Only leads who report to the project owner can propose this change.",
                            "只能由直属项目所有者的负责人提议此变动"
                        )
                    );
                } else if !manager.starts_with("new:") {
                    ensure!(
                        self.in_branch(actor, manager),
                        tr("Select a manager from this team.", "请选择团队内的上级")
                    );
                    self.available(manager)?;
                }
            }
        }

        // Temporary references can only point to an earlier creation in this
        // exact batch. Core assigns the permanent IDs during the transaction.
        let mut created = HashMap::new();
        for (index, edit) in changes.iter().enumerate() {
            let mut patch = json!({});
            if let Some(name) = &edit.name {
                patch["name"] = json!(name.trim());
            }
            if let Some(role) = &edit.role {
                patch["role"] = json!(role.trim());
            }
            if let Some(brief) = &edit.brief {
                patch["brief"] = json!(brief.trim());
            }
            if let Some(id) = &edit.manager_id {
                patch["manager_id"] = if id == "owner" {
                    Value::Null
                } else if id.starts_with("new:") {
                    json!(created.get(id).context(tr(
                        "Create the new manager first in the same proposal.",
                        "新上级必须在同一方案中先创建"
                    ))?)
                } else {
                    json!(id)
                };
            }
            if let Some(id) = &edit.bot_id {
                self.org("bot.update", &json!({"bot_id":id, "bot":patch}), engines)?;
            } else {
                // New teammates never inherit write access, private notes or delegation grants.
                patch["engine"] = json!("codex");
                self.org("bot.create", &json!({"bot":patch}), engines)?;
                created.insert(format!("new:{index}"), self.bots.last().unwrap().id.clone());
            }
        }
        Ok(())
    }

    pub(super) fn propose(&mut self, a: &Attempt, mut draft: Draft) -> Result<()> {
        ensure!(
            self.can_propose(a),
            tr(
                "Proposals are unavailable in this conversation.",
                "本次对话不支持提案"
            )
        );
        let bot = self.available(&a.bot_id)?;
        ensure!(
            self.settings.enabled && bot.revision == a.bot_revision,
            tr("The lead changed.", "负责人已变更")
        );
        let mut schedule_preview = None;
        if let Some(brief) = draft.project_brief() {
            ensure!(
                bot.manager_id.is_none(),
                tr(
                    "Ask a direct report of the project owner to prepare the brief.",
                    "请让直属项目所有者的成员整理项目档案"
                )
            );
            ensure!(
                self.brief_revision == a.brief_revision,
                tr(
                    "The brief has changed. Prepare a new proposal.",
                    "档案已更新，请重新拟定方案"
                )
            );
            ensure!(
                !brief.trim().is_empty(),
                tr("Enter a project brief.", "项目档案不能为空")
            );
            bounded(brief, 8000)?;
        }
        let text = match &mut draft {
            Draft::Brief {
                text,
                project_brief,
            } => {
                ensure!(
                    project_brief.trim() != self.project_brief,
                    tr("Project brief unchanged.", "项目档案没有变化")
                );
                text
            }
            Draft::Goal {
                text,
                title,
                objective,
                reviewer_id,
                base_goal_id,
                read_only,
                ..
            } => {
                ensure!(
                    !title.trim().is_empty()
                        && title.lines().count() == 1
                        && !objective.trim().is_empty(),
                    tr(
                        "Enter a title and requirements for this goal.",
                        "请填写目标标题和要求"
                    )
                );
                bounded(title, 80)?;
                bounded(objective, 16000)?;
                // Pin the exact source shown in the approval card. A different
                // delivery completing while the user considers it cannot win.
                let base = match base_goal_id.as_deref() {
                    Some("source") => None,
                    Some(id) => Some(self.delivery_base(id)?),
                    None => match a.goal_id.as_deref() {
                        Some(id) => {
                            let selected = self.goal(id)?;
                            if selected.status == "delivered" {
                                Some(self.delivery_base(id)?)
                            } else {
                                selected
                                    .base_goal_id
                                    .as_deref()
                                    .map(|id| self.delivery_base(id))
                                    .transpose()?
                            }
                        }
                        None => self.default_base(),
                    },
                };
                // A read-only check should never become the next production
                // version. Follow it back to the original approved files.
                let base = match base {
                    Some(check) if check.read_only => check
                        .base_goal_id
                        .as_deref()
                        .map(|id| self.delivery_base(id))
                        .transpose()?
                        .filter(|g| !g.read_only),
                    base => base,
                };
                *base_goal_id = base.map(|g| g.id.clone());
                let requested = review_request(&a.instruction);
                if reviewer_id.is_none() && !*read_only && requested != Some(false) {
                    *reviewer_id = base
                        .and_then(|g| g.reviewer_id.clone())
                        .filter(|id| self.can_review_goal(&bot.id, id));
                }
                // Guard against a conversational promise of independent review
                // being silently flattened into an ordinary self-submission.
                if reviewer_id.is_none()
                    && requested.unwrap_or_else(|| {
                        [title.as_str(), text.as_str(), objective.as_str()]
                            .iter()
                            .any(|s| review_request(s) == Some(true))
                    })
                {
                    let mut candidates = self
                        .bots
                        .iter()
                        .filter(|m| self.can_review_goal(&bot.id, &m.id) && is_reviewer(&m.role));
                    let candidate = candidates.next().context(
                        tr("No independent reviewer is available. Propose a reviewer before promising a review.", "没有可用的独立复核人，请先提议补充验收成员，不能承诺未安排的验收"),
                    )?;
                    ensure!(
                        candidates.next().is_none(),
                        tr("Multiple reviewers are available. Specify one reviewer_id with can_review_goal set to true.", "有多个复核成员，请明确指定一位 can_review_goal 为真的 reviewer_id")
                    );
                    *reviewer_id = Some(candidate.id.clone());
                }
                if let Some(id) = reviewer_id {
                    ensure!(
                        self.can_review_goal(&bot.id, id),
                        tr("Choose a different member with can_review_goal set to true. You cannot review your own work.", "请从 can_review_goal 为真的成员中选择独立复核人，不能自行复核")
                    );
                }
                text
            }
            Draft::Team { text, changes, .. } => {
                ensure!(
                    self.org_revision == a.org_revision,
                    tr(
                        "The team changed. Prepare a new proposal.",
                        "团队已变更，请重新提出方案"
                    )
                );
                self.clone()
                    .apply_changes(&a.bot_id, changes, &["codex".into()])?;
                text
            }
            Draft::Schedule { text, schedule } => {
                ensure!(
                    a.schedule_revision == self.schedule_revision
                        && a.org_revision == self.org_revision,
                    tr(
                        "The team or schedule changed. Prepare a new proposal.",
                        "成员或安排已变更，请重新提出方案"
                    )
                );
                schedule_preview = Some(self.preview_schedule(schedule)?);
                text
            }
        };
        ensure!(
            !text.trim().is_empty(),
            tr("Explain the proposal.", "请说明提案理由")
        );
        bounded(text, 4000)?;
        let text = text.clone();
        // A follow-up can revise the pending plan. Keep the previous card as history.
        for old in &mut self.proposals {
            if old.status == "pending"
                && old.bot_id == a.bot_id
                && (std::mem::discriminant(&old.draft) == std::mem::discriminant(&draft)
                    || matches!(old.draft, Draft::Brief { .. }) && draft.project_brief().is_some())
            {
                old.status = "superseded".into();
            }
        }
        self.push_message(&a.bot_id, a.goal_id.as_deref(), "bot", &text, &a.client_id);
        let message = self.messages.last().unwrap();
        self.proposals.push(Proposal {
            id: message.id.clone(),
            bot_id: a.bot_id.clone(),
            status: "pending".into(),
            goal_id: None,
            created_at: message.created_at.clone(),
            schedule_preview,
            draft,
        });
        self.event(
            None,
            Some(&a.bot_id),
            "decision",
            tr("Proposal awaiting approval", "方案待确认"),
        );
        Ok(())
    }

    // Organization drafts refer to a specific hierarchy. A goal belongs to a
    // single contact. Unrelated work progress invalidates neither.
    pub(super) fn invalidate_proposals(&mut self, changed_bot: Option<&str>) -> bool {
        let mut changed = false;
        for p in &mut self.proposals {
            if p.status == "pending"
                && (changed_bot.is_none_or(|id| id == p.bot_id)
                    || matches!(&p.draft, Draft::Goal { reviewer_id: Some(r), .. } if changed_bot == Some(r.as_str()))
                    || matches!(p.draft, Draft::Team { .. } | Draft::Schedule { .. }))
            {
                p.status = "outdated".into();
                changed = true;
            }
        }
        changed
    }

    pub(super) fn resolve_proposal(&mut self, p: &Value, engines: &[String]) -> Result<()> {
        let id = required(p, "proposal_id", 128)?;
        let approve = p["approve"].as_bool().context(tr(
            "Confirm whether to apply this proposal.",
            "请确认是否执行方案",
        ))?;
        let index = self
            .proposals
            .iter()
            .position(|v| v.id == id && v.status == "pending")
            .context(tr(
                "This proposal was handled or expired. Check the latest message.",
                "方案已处理或已失效，请查看最新消息",
            ))?;
        let plan = self.proposals[index].clone();
        if !approve {
            self.proposals[index].status = "dismissed".into();
            self.event(
                None,
                Some(&plan.bot_id),
                "dismissed",
                tr("Proposal dismissed", "已忽略方案"),
            );
            return Ok(());
        }
        ensure!(
            self.settings.enabled,
            tr("Enable the team first.", "请先启用团队")
        );
        let bot = self.available(&plan.bot_id)?;
        ensure!(
            engines.contains(&bot.engine),
            tr("Enable the lead’s CLI first.", "请先启用负责人的 CLI")
        );
        // The enclosing change transaction rolls back the entire batch on error.
        if let Some(brief) = plan.draft.project_brief() {
            self.set_brief(brief)?;
        }
        match plan.draft {
            Draft::Brief { .. } => {}
            Draft::Goal {
                title,
                objective,
                reviewer_id,
                read_only,
                base_goal_id,
                ..
            } => {
                if let Some(id) = &reviewer_id {
                    ensure!(
                        self.can_review_goal(&plan.bot_id, id)
                            && engines.contains(&self.available(id)?.engine),
                        tr(
                            "Reviewer unavailable. Ask the lead to update the plan.",
                            "复核成员已不可用，请负责人调整方案"
                        )
                    );
                }
                let request = json!({"client_id":new_id(),"bot_id":plan.bot_id,"title":title,"text":objective,
                    "reviewer_id":reviewer_id,"read_only":read_only,"base_goal_id":base_goal_id});
                self.send_request(&request, true, false)?;
                self.proposals[index].goal_id = Some(self.goals.last().unwrap().id.clone());
            }
            Draft::Team { changes, .. } => {
                self.apply_changes(&plan.bot_id, &changes, engines)?;
            }
            Draft::Schedule { schedule, .. } => {
                self.apply_schedule(
                    &schedule,
                    plan.schedule_preview
                        .as_ref()
                        .context(tr("Missing schedule preview.", "缺少安排预览"))?,
                    engines,
                )?;
            }
        }
        self.proposals[index].status = "applied".into();
        self.event(
            self.proposals[index].goal_id.clone().as_deref(),
            Some(&plan.bot_id),
            "approved",
            tr("Proposal approved", "已确认方案"),
        );
        Ok(())
    }
}

// The explicit reviewer_id chosen by the model is authoritative. For old
// clients only infer a missing ID on unambiguous, positive review requests.
fn review_request(text: &str) -> Option<bool> {
    text.to_lowercase()
        .rsplit(['。', '，', ',', ';', '；', '\n'])
        .find_map(|s| {
            [
                "独立验收",
                "独立复核",
                "独立测试",
                "独立检查",
                "qa 验收",
                "qa验收",
                "qa 复核",
                "qa复核",
                "independent review",
                "independent qa",
                "independent verification",
            ]
            .iter()
            .any(|needle| s.contains(needle))
            .then(|| {
                ![
                    "不需",
                    "不用",
                    "不做",
                    "无需",
                    "不要",
                    "取消",
                    "跳过",
                    "no independent",
                    "without independent",
                    "skip independent",
                ]
                .iter()
                .any(|negation| s.contains(negation))
            })
        })
}

fn is_reviewer(role: &str) -> bool {
    let role = role.to_lowercase();
    [
        "验收", "复核", "质检", "质量", "核查", "测试", "qa", "reviewer", "tester",
    ]
    .iter()
    .any(|needle| role.contains(needle))
}
