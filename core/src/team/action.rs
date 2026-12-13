use super::secretary::Notice;
use super::*;

#[cfg(test)]
#[path = "autonomy_tests.rs"]
mod autonomy_tests;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Assignment {
    target_id: String,
    text: String,
    reviewer_id: Option<String>,
    requires_write: Option<bool>,
    #[serde(default)]
    after: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Action {
    action: String,
    text: String,
    owner_summary: Option<String>,
    target_id: Option<String>,
    reviewer_id: Option<String>,
    requires_write: Option<bool>,
    approved: Option<bool>,
    #[serde(default)]
    evidence: Vec<String>,
    #[serde(default)]
    options: Vec<String>,
    #[serde(default)]
    assignments: Vec<Assignment>,
}

impl Team {
    pub(super) fn reserved_reviewer(&self, goal: &str, id: &str) -> bool {
        self.work.iter().any(|w| {
            w.goal_id == goal && w.status != "cancelled" && w.reviewer_id.as_deref() == Some(id)
        })
    }

    pub fn can_assign(&self, from: &str, to: &str) -> bool {
        let (Ok(actor), Ok(target)) = (self.available(from), self.available(to)) else {
            return false;
        };
        from != to
            && (target.manager_id.as_deref() == Some(from)
                || actor.delegates.iter().any(|d| d == to))
    }
    fn lineage(&self, w: &Work) -> Result<Vec<String>> {
        let mut item = w;
        let mut ids = vec![w.bot_id.clone()];
        while let Some(parent) = &item.parent_id {
            item = self.item(parent)?;
            ensure!(
                ids.len() <= self.work.len(),
                tr("Circular task dependency.", "工作依赖存在循环")
            );
            ids.push(item.bot_id.clone());
        }
        Ok(ids)
    }
    pub fn can_consult(&self, from: &str, to: &str, g: &str) -> bool {
        if from == to || self.available(to).is_err() {
            return false;
        }
        let Ok(bot) = self.bot(from) else {
            return false;
        };
        self.can_assign(from, to)
            || bot.manager_id.as_deref() == Some(to)
            || self.work.iter().any(|w| {
                w.goal_id == g
                    && w.status != "cancelled"
                    && (w.bot_id == to || w.reviewer_id.as_deref() == Some(to))
            })
    }

    fn delegate(&mut self, a: &Attempt, w: &Work, value: &Action) -> Result<()> {
        let lineage = self.lineage(w)?;
        ensure!(
            lineage.len() <= self.settings.max_depth,
            tr("Maximum delegation depth reached.", "已达到委派深度上限")
        );
        let mut assignments = value.assignments.clone();
        if assignments.is_empty() {
            assignments.push(Assignment {
                target_id: value
                    .target_id
                    .clone()
                    .context(tr("Choose a direct report.", "请选择下属"))?,
                text: value.text.clone(),
                reviewer_id: value.reviewer_id.clone(),
                requires_write: value.requires_write,
                after: vec![],
            });
        } else {
            ensure!(
                value.target_id.is_none() && value.reviewer_id.is_none(),
                tr(
                    "Specify the assignee and reviewer in each entry of assignments.",
                    "批量委派时请在每个 assignments 条目中指定成员和复核人"
                )
            );
        }
        ensure!(
            assignments.len() <= 16
                && self.work.iter().filter(|x| x.goal_id == w.goal_id).count() + assignments.len()
                    <= 128,
            tr("Too many assignments.", "委派数量超限")
        );
        // The same goal uses one working copy. A reviewer may not produce
        // another part of that copy, including through a nested delegation.
        let mut producers = std::collections::HashSet::new();
        let mut reviewers = std::collections::HashSet::new();
        for existing in self
            .work
            .iter()
            .filter(|x| x.goal_id == w.goal_id && x.status != "cancelled")
        {
            producers.insert(&existing.bot_id);
            reviewers.extend(existing.reviewer_id.iter());
        }
        for item in &assignments {
            producers.insert(&item.target_id);
            reviewers.extend(item.reviewer_id.iter());
        }
        ensure!(
            producers.is_disjoint(&reviewers),
            tr("Remove the independent reviewer from assignments. Review starts automatically after submission.", "独立复核人不能兼任执行者。请从 assignments 中移除复核人，提交后系统会自动安排复核。")
        );
        // Check the whole batch before queueing anything. A fallback must
        // not release sibling readers before the responsible writer is done.
        let mut blocked = Vec::new();
        for (i, assignment) in assignments.iter_mut().enumerate() {
            ensure!(
                self.can_assign(&w.bot_id, &assignment.target_id)
                    && !lineage.contains(&assignment.target_id),
                tr(
                    "Delegate only to authorized reports. Circular assignments are not allowed.",
                    "只能委派给授权下属，不能循环派工"
                )
            );
            if let Some(r) = &assignment.reviewer_id {
                ensure!(
                    self.can_assign(&w.bot_id, r) && !lineage.contains(r),
                    tr(
                        "Choose a separate reviewer with permission to review this work.",
                        "复核人必须是获授权的独立成员"
                    )
                );
            }
            ensure!(
                !assignment.text.trim().is_empty(),
                tr("Describe the work to be done.", "缺少工作内容")
            );
            bounded(&assignment.text, 16000)?;
            ensure!(
                assignment.after.iter().all(|index| *index < i),
                tr(
                    "Dependencies must refer to earlier items in the same batch.",
                    "只能依赖同批先前工作"
                )
            );
            let target = self.available(&assignment.target_id)?;
            let needs_write = assignment
                .requires_write
                .or(value.requires_write)
                .unwrap_or_else(|| {
                    // Legacy delegates do not declare capabilities. Do not turn
                    // an explicit file operation into a read-only assignment.
                    let text = assignment.text.to_lowercase();
                    [
                        "写入文件",
                        "修改文件",
                        "保存文件",
                        "保存为",
                        "创建文件",
                        "制作并保存",
                        "制作网页",
                        "写入 ",
                        "create a file",
                        "save the file",
                        "write to ",
                    ]
                    .iter()
                    .any(|phrase| text.contains(phrase))
                        && ![
                            "不要",
                            "不能",
                            "无需",
                            "不允许",
                            "禁止",
                            "只读",
                            "do not",
                            "without",
                        ]
                        .iter()
                        .any(|phrase| text.contains(phrase))
                });
            assignment.requires_write = Some(needs_write);
            if needs_write {
                ensure!(
                    !self.goal(&w.goal_id)?.read_only,
                    tr(
                        "The owner authorized a read-only check. Do not assign edits.",
                        "用户只授权本次检查，不可派发写入工作。请只读核查。"
                    )
                );
                if !target.write {
                    blocked.push(target.name.clone());
                }
            }
        }
        if !blocked.is_empty() {
            ensure!(
                a.write,
                tr("This member has read-only access. Assign the work to someone with edit access or ask the lead to save the files.", "目标成员只读。请改派给有写权限的下属，或告知负责人需要由可写成员保存成果。")
            );
            let replan = tr("Assignments withdrawn", "已收回本批分工");
            ensure!(
                !a.instruction.starts_with("Assignments withdrawn") && !a.instruction.starts_with("已收回本批分工"),
                tr("Save the files yourself before requesting read-only checks. Do not delegate these edits again.", "请亲自完成并保存，再派只读检查。不要重复委派写入。")
            );
            let explanation = localized!(
                "{replan}. {} can only read. Save the files yourself before asking them to check the result.", "{replan}。{}只能读取，由你先完成并保存成果，再安排他们检查。",
                blocked.join(tr(", ", "、"))
            );
            self.item_mut(&w.id)?.status = "queued".into();
            self.set_status(&w.goal_id, "queued", &explanation)?;
            self.event(Some(&w.goal_id), Some(&w.bot_id), "replanned", &explanation);
            return self.enqueue(
                w, "work",
                &localized!("{explanation} No assignments were sent. After saving, delegate the remaining work. Set requires_write=false for read-only checks.", "{explanation}原本批次尚未派发，其他分工可在保存后安排。只读检查用 requires_write=false。"),
            );
        }
        let mut children: Vec<String> = vec![];
        for assignment in assignments {
            let deps = assignment
                .after
                .iter()
                .map(|i| {
                    children.get(*i).cloned().context(tr(
                        "Dependencies must refer to earlier items in the same batch.",
                        "只能依赖同批先前工作",
                    ))
                })
                .collect::<Result<Vec<_>>>()?;
            let child = self.work_for(
                &w.goal_id,
                &assignment.target_id,
                assignment.reviewer_id,
                Some(w.id.clone()),
                &assignment.text,
                deps,
            )?;
            self.item_mut(&child)?.requires_write = assignment.requires_write.unwrap_or(false);
            children.push(child);
            self.event(
                Some(&w.goal_id),
                Some(&w.bot_id),
                "assigned",
                &localized!(
                    "Assigned to {} · {}",
                    "交给 {} · {}",
                    self.bot(&assignment.target_id)?.name,
                    assignment.text
                ),
            );
        }
        self.item_mut(&w.id)?.status = "waiting".into();
        Ok(())
    }

    fn accept(&mut self, wid: &str) -> Result<()> {
        self.item_mut(wid)?.status = "accepted".into();
        let w = self.item(wid)?.clone();
        if let Some(parent) = &w.parent_id {
            if self
                .work
                .iter()
                .filter(|x| x.parent_id.as_ref() == Some(parent))
                .all(|x| matches!(x.status.as_str(), "accepted" | "cancelled"))
            {
                self.item_mut(parent)?.status = "queued".into();
                let parent = self.item(parent)?.clone();
                self.enqueue(
                    &parent,
                    "work",
                    tr("All subtasks are done. Verify the result and identify anything untested, then submit. Avoid duplicate assignments. The designated reviewer will be called automatically.", "全部子项已完成。核对实际成果和未测项后汇总提交，无需重复派工。若已指定复核人，提交后系统会自动安排复核。"),
                )?;
            }
        } else {
            let g = self.goal(&w.goal_id)?.clone();
            ensure!(
                w.bot_id == g.owner_id,
                tr("Only the owner of the goal can deliver it.", "交付人不符")
            );
            ensure!(
                !self
                    .work
                    .iter()
                    .any(|x| x.goal_id == g.id
                        && !matches!(x.status.as_str(), "accepted" | "cancelled")),
                tr("Some work is still in progress.", "仍有未完成的工作")
            );
            let summary = w.owner_summary.as_deref();
            self.set_status(&g.id, "delivered", summary.unwrap_or(&w.result))?;
            self.goal_mut(&g.id)?.result = w.result.clone();
            // Keep the deliverable verbatim. A copied local chat message
            // should also carry the real decision made after submission.
            let mut message = w.result.clone();
            if let Some(id) = w.reviewer_id.as_deref() {
                if !g.client_id.starts_with("external:") && !w.review_note.is_empty() {
                    let name = &self.bot(id)?.name;
                    message.push_str(&localized!(
                        "\n\nIndependent review passed ({name})\n{}",
                        "\n\n独立复核已通过（{name}）\n{}",
                        w.review_note
                    ));
                }
            }
            self.push_message(&g.owner_id, Some(&g.id), "bot", &message, &g.client_id);
            self.event(Some(&g.id), Some(&g.owner_id), "delivered", &w.result);
            self.notify_secretary(&g.id, Notice::Delivered(summary));
        }
        Ok(())
    }

    // Called on a disposable copy for tool validation, and inside the completion transaction
    // for publication. Nothing is committed on cancellation, refusal, or a failed worker.
    pub fn apply(&mut self, a: &Attempt, value: &Action) -> Result<()> {
        let actor = &a.bot_id;
        let w = self
            .item(a.work_id.as_deref().context(tr(
                "A conversation cannot change active work.",
                "纯咨询无权更改工作",
            ))?)?
            .clone();
        let g = &w.goal_id;
        let text = value.text.trim();
        ensure!(!text.is_empty(), tr("Describe the work.", "缺少工作说明"));
        bounded(text, 64000)?;
        if let Some(summary) = &value.owner_summary {
            ensure!(
                value.action == "deliver" && !summary.trim().is_empty(),
                tr(
                    "Only final deliveries can include a delivery summary.",
                    "交付简报仅用于最终成果"
                )
            );
            bounded(summary, 240)?;
        }
        ensure!(
            a.work_version == w.version && self.goal(g)?.active(),
            tr("The goal changed or stopped.", "目标已变更或停止")
        );
        match a.kind.as_str() {
            "work" => ensure!(
                actor == &w.bot_id,
                tr(
                    "Only the current assignee can submit this work.",
                    "仅当前执行者可以提交"
                )
            ),
            "ask" => ensure!(
                value.action == "reply",
                tr("Only a reply is allowed here.", "咨询只能回复")
            ),
            "review" => ensure!(
                Some(actor) == w.reviewer_id.as_ref()
                    && matches!(value.action.as_str(), "review" | "escalate"),
                tr(
                    "Only the designated reviewer can act.",
                    "仅由指定复核人处理"
                )
            ),
            _ => bail!(tr("Unsupported action.", "不支持此操作")),
        }
        self.set_status(g, "running", text)?;
        self.event(Some(g), Some(actor), &value.action, text);
        match value.action.as_str() {
            "delegate" if a.kind == "work" => self.delegate(a, &w, value)?,
            "ask" if a.kind == "work" => {
                let target = value
                    .target_id
                    .as_deref()
                    .context(tr("Choose a Bot to ask.", "请选择咨询对象"))?;
                ensure!(
                    !self.reserved_reviewer(g, target),
                    tr("The independent reviewer cannot help produce the work. Submit it for automatic review.", "独立复核人不能参与制作或咨询。请直接提交成果，系统会自动安排复核。")
                );
                ensure!(
                    self.can_consult(actor, target, g),
                    tr(
                        "Ask a participant in this goal or a direct report.",
                        "请咨询本目标参与人或直属成员"
                    )
                );
                self.item_mut(&w.id)?.status = "waiting".into();
                self.queue(Attempt {
                    kind: "ask".into(),
                    bot_id: target.into(),
                    work_id: Some(w.id),
                    goal_id: Some(g.clone()),
                    work_version: w.version,
                    instruction: text.into(),
                    return_to: Some(actor.clone()),
                    ..Default::default()
                });
            }
            "reply" if a.kind == "ask" => {
                ensure!(
                    a.return_to.as_ref() == Some(&w.bot_id),
                    tr("This question has expired.", "咨询已失效")
                );
                self.item_mut(&w.id)?.status = "queued".into();
                self.enqueue(
                    &w,
                    "work",
                    &localized!(
                        "Advice from {} · {}",
                        "{} 的咨询回复（仅作参考）：{}",
                        self.bot(actor)?.name,
                        text
                    ),
                )?;
            }
            "submit" | "deliver" if a.kind == "work" => {
                ensure!(
                    (value.action == "deliver") == w.parent_id.is_none(),
                    tr(
                        "Use deliver for the main goal and submit for subtasks.",
                        "根目标用 deliver，子项用 submit"
                    )
                );
                ensure!(
                    !value.evidence.is_empty() && value.evidence.len() <= 64,
                    tr("Include evidence for review.", "需要提供验收依据")
                );
                for e in &value.evidence {
                    ensure!(
                        !e.trim().is_empty(),
                        tr("Review evidence cannot be empty.", "验收依据不能为空")
                    );
                    bounded(e, 4000)?;
                }
                ensure!(
                    self.work
                        .iter()
                        .filter(|x| x.parent_id.as_ref() == Some(&w.id))
                        .all(|x| matches!(x.status.as_str(), "accepted" | "cancelled")),
                    tr("Wait for your reports to finish.", "请等待下属完成")
                );
                let entry = self.item_mut(&w.id)?;
                entry.result = text.into();
                entry.owner_summary = value
                    .owner_summary
                    .as_deref()
                    .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "));
                entry.evidence = value.evidence.clone();
                if w.reviewer_id.is_some() {
                    entry.status = "review".into();
                    self.enqueue(
                        &w,
                        "review",
                        tr("Independently check this submission and the evidence. Use review to record your decision.", "独立复核本次提交的版本与验收依据，用 review 给出结论。"),
                    )?;
                } else {
                    self.accept(&w.id)?;
                }
            }
            "review" if a.kind == "review" => {
                ensure!(
                    !w.evidence.is_empty() && w.status == "review",
                    tr(
                        "There is no submission ready for review.",
                        "没有可验收的候选版本"
                    )
                );
                self.item_mut(&w.id)?.review_note = clip(text, 4000);
                if value.approved.context(tr(
                    "Specify whether the submission passes review.",
                    "请明确是否通过",
                ))? {
                    self.accept(&w.id)?;
                } else {
                    let over = w.rework >= self.settings.max_rework;
                    let entry = self.item_mut(&w.id)?;
                    entry.result.clear();
                    entry.owner_summary = None;
                    entry.evidence.clear();
                    entry.status = "queued".into();
                    entry.rework += 1;
                    entry.version += 1;
                    let next = entry.clone();
                    self.enqueue(
                        &next,
                        "work",
                        &localized!(
                            "Submission {} did not pass review. Address this feedback and resubmit. {}", "第 {} 次提交未通过复核，请根据以下理由修改并重新提交：{}",
                            w.version, text
                        ),
                    )?;
                    self.event(
                        Some(g),
                        Some(actor),
                        "rejected",
                        &localized!(
                            "Submission {} returned · {}",
                            "第 {} 次提交被退回 · {}",
                            w.version,
                            text
                        ),
                    );
                    if over {
                        self.pause(
                            g,
                            tr(
                                "Revision limit reached. Waiting for approval.",
                                "达到自动返工上限，等待确认",
                            ),
                        )?;
                        self.notify_secretary(g, Notice::ReworkLimit);
                    }
                }
            }
            "escalate" => {
                ensure!(
                    value.options.len() <= 32,
                    tr("Too many options.", "备选项过多")
                );
                for opt in &value.options {
                    bounded(opt, 1000)?;
                }
                self.item_mut(&w.id)?.status = "waiting".into();
                self.decisions.push(Decision {
                    id: new_id(),
                    goal_id: g.clone(),
                    bot_id: actor.into(),
                    question: text.into(),
                    options: value.options.clone(),
                    answer: None,
                    status: "open".into(),
                    created_at: now(),
                    attempt_id: a.id.clone(),
                });
                self.set_status(g, "waiting", text)?;
                self.event(Some(g), Some(actor), "decision", text);
                self.notify_secretary(g, Notice::Decision(text));
            }
            "report" if a.kind == "work" => {
                self.item_mut(&w.id)?.status = "queued".into();
                self.enqueue(
                    &w,
                    "work",
                    &localized!(
                        "Last progress update · {text}. Finish the work and submit it.",
                        "上次工作进度：{text}。继续完成并提交。"
                    ),
                )?;
            }
            _ => bail!(tr(
                "Your role does not allow this action.",
                "当前身份不能执行该操作"
            )),
        }
        self.refresh_goal(g)
    }
}
