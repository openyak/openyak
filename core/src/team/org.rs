use super::*;
use std::collections::{HashMap, HashSet};

fn merge<T: Serialize + serde::de::DeserializeOwned>(
    dst: &mut T,
    patch: &Value,
    readonly: &[&str],
) -> Result<()> {
    let mut original = serde_json::to_value(&*dst)?;
    for (k, v) in patch
        .as_object()
        .context(tr("Settings are missing.", "缺少设置信息"))?
    {
        if !readonly.contains(&k.as_str()) {
            ensure!(
                original.get(k).is_some(),
                localized!("Unsupported setting {k}", "不支持的设置 {k}")
            );
            original[k] = v.clone();
        }
    }
    *dst = serde_json::from_value(original)?;
    Ok(())
}

impl Team {
    // Called on first entry, under the same project transaction as all other
    // team writes. An intentionally emptied or disabled team stays that way.
    pub fn bootstrap(&mut self, project: &str, engines: &[String]) -> Result<bool> {
        if !self.bots.is_empty() || !self.settings.enabled {
            return Ok(false);
        }
        ensure!(
            engines.iter().any(|e| e == "codex"),
            tr("Enable Codex first.", "请先启用 Codex")
        );
        let lead = Bot {
            id: new_id(),
            name: tr("Maya", "林岚").into(),
            role: tr("Project lead", "项目负责人").into(),
            system_role: Some("lead".into()),
            brief: tr("I’ll help you set priorities, break down the work and bring in the right people to get it done.", "和你确定方向，拆解目标，按需组建团队并跟进交付。").into(),
            engine: "codex".into(),
            max_turns: 20,
            revision: 1,
            write: true,
            ..Default::default()
        };
        let secretary = Bot {
            id: new_id(),
            name: tr("Alex", "程悦").into(),
            role: tr("Secretary", "秘书").into(),
            system_role: Some("secretary".into()),
            brief: tr(
                "I’ll track progress, flag decisions and schedule regular updates for you.",
                "用简单的话汇总进展，提醒你关注风险和待决定的事。也可以让我安排定期汇报。",
            )
            .into(),
            engine: "codex".into(),
            max_turns: 20,
            revision: 1,
            ..Default::default()
        };
        let greeting = localized!(
            "What problem would you like this project to solve?\n\nI’m {}, your project lead for {}. \
             I’ll bring in teammates as we need them. {}, your secretary, will keep you up to date \
             and flag decisions that need your input.",
            "你希望这个项目解决什么问题？\n\n我是{}，负责推进「{}」。我会按需组建团队，秘书{}会帮你跟进进度、整理需要你决定的事。",
            lead.name, project.trim(), secretary.name,
        );
        let contact = lead.id.clone();
        self.bots.extend([lead, secretary]);
        self.settings.default_bot_id = Some(contact.clone());
        self.validate_org()?;
        self.org_revision += 1;
        self.push_message(
            &contact,
            None,
            "bot",
            &greeting,
            &format!("welcome:{contact}"),
        );
        self.event(
            None,
            Some(&contact),
            "bootstrap",
            tr(
                "Your project lead and secretary are ready.",
                "项目负责人和秘书已就位",
            ),
        );
        Ok(true)
    }

    pub fn validate_org(&self) -> Result<()> {
        let s = &self.settings;
        ensure!(
            (1..=6).contains(&s.concurrency)
                && (1..=100).contains(&s.max_turns)
                && (1..=1440).contains(&s.max_minutes)
                && s.max_ktokens <= 100_000
                && s.max_rework <= 5
                && (1..=8).contains(&s.max_depth),
            tr("Check the project’s run limits.", "项目运行上限无效")
        );
        bounded(&s.memory, 8000)?;
        if let Some(id) = &s.default_bot_id {
            self.bot(id)?;
        }
        let mut names = HashSet::new();
        for b in self.bots.iter().filter(|b| !b.archived) {
            ensure!(
                !b.name.trim().is_empty()
                    && !b.role.trim().is_empty()
                    && !b.brief.trim().is_empty(),
                tr(
                    "Enter a name, role and responsibilities.",
                    "请填写名字、岗位和职责"
                )
            );
            bounded(&b.name, 60)?;
            bounded(&b.role, 60)?;
            bounded(&b.brief, 8000)?;
            bounded(&b.memory, 8000)?;
            bounded(&b.model, 128)?;
            ensure!(
                (1..=100).contains(&b.max_turns),
                tr(
                    "Set the Bot’s turn limit between 1 and 100.",
                    "成员调用上限须为 1 到 100"
                )
            );
            ensure!(
                ["codex", "claude", "custom"].contains(&b.engine.as_str()),
                tr("Unknown runtime.", "未知运行方式")
            );
            ensure!(
                names.insert(b.name.trim().to_lowercase()),
                tr(
                    "A Bot in this project already has that name.",
                    "项目中已有同名 Bot"
                )
            );
            let mut chain = HashSet::from([&b.id]);
            let mut cursor = b;
            while let Some(id) = &cursor.manager_id {
                ensure!(
                    chain.insert(id),
                    tr("Reporting lines cannot form a loop.", "汇报关系不能成环")
                );
                cursor = self.bot(id)?;
            }
            for id in &b.delegates {
                ensure!(
                    id != &b.id,
                    tr(
                        "A Bot cannot grant itself extra permissions.",
                        "不能给自己额外授权"
                    )
                );
                self.bot(id)?;
            }
        }
        Ok(())
    }

    pub fn configure(&mut self, p: &Value) -> Result<()> {
        merge(&mut self.settings, &p["settings"], &[])?;
        self.validate_org()?;
        if !self.settings.enabled {
            self.invalidate_proposals(None);
            for g in self.goals.clone().into_iter().filter(Goal::active) {
                self.pause(&g.id, tr("The project team is disabled.", "项目团队已停用"))?;
            }
            for a in self
                .attempts
                .iter_mut()
                .filter(|a| a.live() && a.kind == "dialog")
            {
                a.stop(
                    "cancelled",
                    tr("The project team is disabled.", "项目团队已停用"),
                );
            }
        }
        self.event(
            None,
            None,
            "settings",
            tr("Team settings updated.", "已更新团队设置"),
        );
        Ok(())
    }

    pub fn org(&mut self, method: &str, p: &Value, engines: &[String]) -> Result<()> {
        let mut b = if method == "bot.create" {
            Bot {
                id: new_id(),
                engine: engines.first().cloned().unwrap_or("codex".into()),
                max_turns: 20,
                ..Default::default()
            }
        } else if method == "bot.restore" {
            let id = required(p, "bot_id", 128)?;
            self.bots
                .iter()
                .find(|b| b.id == id && b.archived && b.system_role.is_some())
                .context(tr("This contact cannot be restored.", "无法恢复此联系人"))?
                .clone()
        } else {
            self.bot(required(p, "bot_id", 128)?)?.clone()
        };
        if !p["revision"].is_null() {
            ensure!(
                p["revision"].as_u64() == Some(b.revision),
                tr(
                    "This Bot has changed. Reopen its settings.",
                    "成员已变更，请重新打开设置"
                )
            );
        }
        let old = b.clone();
        if method == "bot.archive" {
            ensure!(
                !self
                    .bots
                    .iter()
                    .any(|x| !x.archived && x.manager_id.as_ref() == Some(&b.id)),
                tr(
                    "Reassign this Bot’s direct reports first.",
                    "请先转移直属下属"
                )
            );
            ensure!(
                !self
                    .goals
                    .iter()
                    .filter(|g| !g.closed())
                    .any(|g| g.owner_id == b.id
                        || g.reviewer_id.as_ref() == Some(&b.id)
                        || self.work.iter().any(|w| w.goal_id == g.id
                            && w.status != "cancelled"
                            && (w.bot_id == b.id || w.reviewer_id.as_ref() == Some(&b.id)))),
                tr(
                    "Resolve this Bot’s unfinished goals first.",
                    "请先处理该成员的未完成目标"
                )
            );
            for member in &mut self.bots {
                member.delegates.retain(|x| x != &b.id);
            }
            self.schedules.retain(|s| s.bot_id != b.id);
            b.archived = true;
            b.paused = true;
        } else if method == "bot.restore" {
            b.archived = false;
            b.paused = false;
            b.manager_id = None;
            b.delegates.clear();
        } else {
            merge(
                &mut b,
                &p["bot"],
                &["id", "archived", "revision", "system_role"],
            )?;
            if old.engine != b.engine || method == "bot.create" {
                ensure!(
                    engines.contains(&b.engine),
                    tr(
                        "This runtime is unavailable. Check the CLI configuration.",
                        "此运行方式不可用，请检查原生 CLI 配置"
                    )
                );
            }
            b.name = b.name.trim().into();
        }
        b.revision += 1;
        if method == "bot.create" {
            self.bots.push(b.clone());
            self.settings.enabled = true;
        } else {
            *self.bots.iter_mut().find(|x| x.id == b.id).unwrap() = b.clone();
        }
        if self.settings.default_bot_id.is_none()
            || (b.archived && self.settings.default_bot_id.as_ref() == Some(&b.id))
        {
            self.settings.default_bot_id = self
                .bots
                .iter()
                .find(|b| !b.archived && !b.paused)
                .map(|b| b.id.clone());
        }
        self.validate_org()?;
        self.org_revision += 1;
        self.invalidate_proposals(Some(&b.id));
        if method != "bot.create" {
            let revoked = b.paused
                || b.manager_id != old.manager_id
                || b.delegates != old.delegates
                || b.engine != old.engine
                || b.write != old.write;
            for g in self.goals.clone().iter().filter(|g| g.active()) {
                let owns = self.work.iter().any(|w| {
                    w.goal_id == g.id
                        && w.status != "cancelled"
                        && w.status != "accepted"
                        && (w.bot_id == b.id || w.reviewer_id.as_ref() == Some(&b.id))
                });
                let busy = self.attempts.iter().any(|a| {
                    a.bot_id == b.id
                        && a.goal_id.as_ref() == Some(&g.id)
                        && (a.status == "running" || a.live() && revoked)
                });
                if (revoked && owns) || busy {
                    self.pause(
                        &g.id,
                        tr(
                            "A Bot’s settings changed. Check the scope before resuming.",
                            "成员配置已变更，请确认工作范围后恢复",
                        ),
                    )?;
                }
            }
            for a in self
                .attempts
                .iter_mut()
                .filter(|a| a.bot_id == b.id && a.live() && a.kind == "dialog")
            {
                a.stop(
                    "cancelled",
                    tr("A Bot’s settings changed.", "成员配置已变更"),
                );
            }
        }
        self.event(
            None,
            Some(&b.id),
            method,
            &localized!(
                "{} · {} · Revision {}",
                "{} · {} · 第 {} 版",
                b.name,
                b.role,
                b.revision
            ),
        );
        Ok(())
    }

    pub fn template(&mut self, p: &Value, source: Option<Team>, engines: &[String]) -> Result<()> {
        let first = self.bots.len();
        ensure!(
            first == 0 || self.bots.iter().all(|b| b.archived),
            tr(
                "Templates require an empty team. Existing Bots are preserved.",
                "请在空团队中应用模板，现有成员不会被覆盖"
            )
        );
        let engine = p["engine"]
            .as_str()
            .or_else(|| engines.first().map(String::as_str))
            .context(tr("No native runtime found.", "找不到原生运行时"))?;
        ensure!(
            engines.iter().any(|e| e == engine),
            tr("The selected runtime is unavailable.", "当前引擎不可用")
        );
        let mut contact = None;
        if let Some(origin) = source {
            ensure!(
                origin.project_id != self.project_id,
                tr(
                    "Choose a different project to copy from.",
                    "不能复制相同项目"
                )
            );
            let ids: HashMap<_, _> = origin
                .bots
                .iter()
                .filter(|b| !b.archived)
                .map(|b| (b.id.clone(), new_id()))
                .collect();
            ensure!(
                !ids.is_empty(),
                tr(
                    "The source project has no active team members.",
                    "来源项目没有成员"
                )
            );
            contact = origin
                .settings
                .default_bot_id
                .and_then(|id| ids.get(&id).cloned());
            for b in origin.bots.into_iter().filter(|b| !b.archived) {
                self.bots.push(Bot {
                    id: ids[&b.id].clone(),
                    system_role: b.system_role,
                    name: b.name,
                    role: b.role,
                    brief: b.brief,
                    manager_id: b.manager_id.and_then(|id| ids.get(&id).cloned()),
                    engine: engine.into(),
                    max_turns: 20,
                    revision: 1,
                    ..Default::default()
                });
            }
        } else {
            let rows: &[(&str, &str, &str, Option<usize>, bool)] = match p["template"].as_str() {
                Some("solo") => &[(
                    tr("Casey", "小羽"),
                    tr("Personal assistant", "个人助手"),
                    tr("Complete assigned work, verify the results and report back.", "处理交办的工作，核实结果后汇报。"),
                    None,
                    true,
                )],
                Some("engineering") => &[
                    (
                        tr("Maya", "林岚"),
                        "CTO",
                        tr("Own delivery. Ask the PM to coordinate the work, then check the result against the agreed scope and report back.", "负责交付。先委派 PM 协调，收到结果后核对范围并向用户汇报。"),
                        None,
                        false,
                    ),
                    (
                        tr("Jordan", "乔安"),
                        "PM",
                        tr("Define acceptance criteria, assign the work to the developer and name QA as the reviewer. Check the final result.", "制定验收要求，委派开发并指定 QA 为复核人。核对交付成果。"),
                        Some(0),
                        false,
                    ),
                    (
                        tr("Sam", "陈栩"),
                        tr("Developer", "开发"),
                        tr("Implement and test the requested changes in the working copy. Address review feedback.", "在当前工作副本实现并验证需求，根据复核意见返工。"),
                        Some(1),
                        true,
                    ),
                    (
                        tr("Riley", "叶青"),
                        "QA",
                        tr("Independently verify the developer’s work. Explain what passed or what needs to change.", "独立验证开发的交付成果。列出通过依据或具体退回原因。"),
                        Some(1),
                        false,
                    ),
                ],
                Some("editorial") => &[
                    (
                        tr("Avery", "苏禾"),
                        tr("Editor-in-chief", "主编"),
                        tr("Ask the planning editor to coordinate the draft. Check facts and style before delivery. Publish only with approval.", "委派策划，核对事实与风格后交稿。未经同意不发布。"),
                        None,
                        false,
                    ),
                    (
                        tr("Taylor", "方宁"),
                        tr("Planning editor", "策划"),
                        tr("Outline the piece, assign it to the writer and name the fact-checker as the reviewer.", "确定结构，交由撰稿起草并指定核查员为复核人。"),
                        Some(0),
                        false,
                    ),
                    (
                        tr("Robin", "唐言"),
                        tr("Writer", "撰稿"),
                        tr("Write a complete draft for review. Cite sources and flag uncertainties.", "撰写可审阅的完整稿件，标明事实来源与存疑之处。"),
                        Some(1),
                        true,
                    ),
                    (
                        tr("Morgan", "沈真"),
                        tr("Fact-checker", "核查员"),
                        tr("Independently check quotes, facts, timing and structure. Send unverifiable claims back for revision.", "独立复核引述、事实、时长和结构，退回无法核实的论断。"),
                        Some(1),
                        false,
                    ),
                ],
                _ => bail!(tr("Unknown team template.", "未知团队模板")),
            };
            for &(name, role, brief, manager, write) in rows {
                self.bots.push(Bot {
                    id: new_id(),
                    name: name.into(),
                    role: role.into(),
                    brief: brief.into(),
                    manager_id: manager.map(|i| self.bots[first + i].id.clone()),
                    engine: engine.into(),
                    max_turns: 20,
                    write,
                    revision: 1,
                    ..Default::default()
                });
            }
        }
        self.settings.default_bot_id = Some(contact.unwrap_or_else(|| self.bots[first].id.clone()));
        self.settings.enabled = true;
        self.validate_org()?;
        self.org_revision += 1;
        self.invalidate_proposals(None);
        self.event(None, None, "template", tr("Team created.", "团队已创建"));
        Ok(())
    }
}
