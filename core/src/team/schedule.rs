//! Calendar rules use the computer's local wall clock. Only next_at, the wake-up
//! time for the durable queue, is stored as an absolute instant.
use super::*;
use chrono::{DateTime, Datelike, Duration, Local, NaiveTime, TimeZone};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct ScheduleChange {
    pub op: String,
    pub schedule_id: Option<String>,
    bot_id: Option<String>,
    kind: Option<String>,
    instruction: Option<String>,
    time: Option<String>,
    weekdays: Option<Vec<u8>>,
    every_minutes: Option<i64>,
    once_at: Option<String>,
}

impl Schedule {
    pub(super) fn next(&self, after: DateTime<Utc>) -> Result<String> {
        if self.kind == "reminder" {
            ensure!(
                self.next_at.parse::<DateTime<Utc>>()? > after,
                tr("Choose a future reminder time.", "请选择未来的提醒时间")
            );
            return Ok(self.next_at.clone());
        }
        let Some(clock) = &self.time else {
            ensure!(
                (1..=525600).contains(&self.every_minutes),
                tr(
                    "Choose an interval from 1 to 525600 minutes.",
                    "执行间隔无效"
                )
            );
            return Ok((after + Duration::minutes(self.every_minutes)).to_rfc3339());
        };
        let time = NaiveTime::parse_from_str(clock, "%H:%M")
            .context(tr("Use the 24-hour clock.", "请使用 24 小时制时间"))?;
        ensure!(
            clock == &time.format("%H:%M").to_string(),
            tr("Enter the time in HH:MM format.", "请使用 HH:MM 格式")
        );
        let today = after.with_timezone(&Local).date_naive();
        for offset in 0..=7 {
            let date = today + Duration::days(offset);
            let weekday = date.weekday().number_from_monday() as u8;
            if !self.weekdays.is_empty() && !self.weekdays.contains(&weekday) {
                continue;
            }
            // Choose the first occurrence of a repeated autumn hour. If the
            // clock jumps forward, use the first valid minute after the gap.
            let mut candidate = date.and_time(time);
            while candidate.date() == date {
                if let Some(local) = Local.from_local_datetime(&candidate).earliest() {
                    if local > after {
                        return Ok(local.with_timezone(&Utc).to_rfc3339());
                    }
                    break;
                }
                candidate += Duration::minutes(1);
            }
        }
        bail!(tr(
            "Could not calculate the next run time.",
            "无法计算下次执行时间"
        ))
    }

    fn same_plan(&self, other: &Self) -> bool {
        (self.kind != "reminder" || self.next_at == other.next_at)
            && self.bot_id == other.bot_id
            && self.kind == other.kind
            && self.text == other.text
            && self.time == other.time
            && self.weekdays == other.weekdays
            && self.every_minutes == other.every_minutes
    }
}

impl Team {
    // Resolve partial requests against the authoritative project snapshot. A
    // secretary can draft for a peer. Only the project owner's approval commits.
    pub(super) fn preview_schedule(&self, change: &ScheduleChange) -> Result<Schedule> {
        let creating = change.op == "create";
        let existing = if let Some(id) = &change.schedule_id {
            ensure!(
                !creating,
                tr(
                    "Omit the schedule ID when creating a schedule.",
                    "新安排不能指定编号"
                )
            );
            Some(
                self.schedules
                    .iter()
                    .find(|s| &s.id == id)
                    .context(tr("Schedule not found.", "找不到这项安排"))?,
            )
        } else {
            ensure!(
                creating,
                tr("Choose a schedule to change.", "请指定要调整的安排")
            );
            None
        };
        let mut item = existing.cloned().unwrap_or_else(|| Schedule {
            id: new_id(),
            enabled: true,
            ..Default::default()
        });
        let calendar = change.time.is_some() || change.weekdays.is_some();
        let repeat = calendar || change.every_minutes.is_some();
        let timing = repeat || change.once_at.is_some();
        match change.op.as_str() {
            "create" | "update" => {
                if let Some(id) = &change.bot_id {
                    item.bot_id = id.clone();
                }
                if let Some(kind) = &change.kind {
                    ensure!(
                        matches!(kind.as_str(), "report" | "goal" | "reminder")
                            && (creating || (kind == "reminder") == (item.kind == "reminder")),
                        tr(
                            "Choose a recurring report or assignment.",
                            "请选择定期汇报或交办"
                        )
                    );
                    item.kind = kind.clone();
                }
                ensure!(
                    !item.kind.is_empty(),
                    tr("Specify a report or an assignment.", "请指定汇报或交办")
                );
                if let Some(text) = &change.instruction {
                    item.text = text.trim().into();
                }
                ensure!(
                    item.kind == "digest" || !item.text.is_empty(),
                    tr(
                        "Describe what to report or what work to assign.",
                        "请说明需要汇报或交办什么"
                    )
                );
                bounded(&item.text, 16000)?;
                ensure!(
                    if item.kind == "reminder" {
                        !repeat && (!creating || change.once_at.is_some())
                    } else {
                        change.once_at.is_none()
                    },
                    tr(
                        "One-time reminders need only once_at, with a date and time zone.",
                        "单次提醒请只指定含日期和时区的提醒时间"
                    )
                );
                if let Some(date) = &change.once_at {
                    item.next_at = date.parse::<DateTime<Utc>>()?.to_rfc3339();
                }
                if let Some(interval) = change.every_minutes {
                    ensure!(
                        !calendar,
                        tr(
                            "Choose either a time of day or an interval.",
                            "请使用日历时间或间隔中的一种"
                        )
                    );
                    item.every_minutes = interval;
                    item.time = None;
                    item.weekdays.clear();
                } else if calendar {
                    item.every_minutes = 0;
                    if let Some(clock) = &change.time {
                        item.time = Some(clock.clone());
                    }
                    ensure!(
                        item.time.is_some(),
                        tr("Enter the local time.", "请填写本地时间")
                    );
                    if let Some(days) = &change.weekdays {
                        item.weekdays = days.clone();
                        item.weekdays.sort_unstable();
                        item.weekdays.dedup();
                        ensure!(
                            days.len() == item.weekdays.len()
                                && days.iter().all(|d| (1..=7).contains(d)),
                            tr("Check the selected days of the week.", "每周日期无效")
                        );
                    }
                }
                ensure!(
                    !creating || timing,
                    tr("Specify when this should run.", "请指定执行时间")
                );
                ensure!(
                    !self.schedules.iter().any(|s| s.same_plan(&item)),
                    tr(
                        "An identical schedule already exists. Check it before making changes.",
                        "已有相同安排，请核对后再调整"
                    )
                );
            }
            "pause" | "resume" | "cancel" => {
                ensure!(
                    !timing
                        && change.kind.is_none()
                        && change.bot_id.is_none()
                        && change.instruction.is_none(),
                    tr(
                        "A schedule cannot be edited while pausing, resuming or cancelling it.",
                        "暂停、恢复或取消时不能修改内容"
                    )
                );
                if change.op != "cancel" {
                    let enabled = change.op == "resume";
                    ensure!(
                        item.enabled != enabled,
                        tr(
                            "This schedule is already in the requested state.",
                            "这项安排已处于指定状态"
                        )
                    );
                    item.enabled = enabled;
                }
            }
            _ => bail!(tr("Unsupported schedule action.", "不支持此安排操作")),
        }
        if !matches!(change.op.as_str(), "cancel" | "pause") {
            let bot = self.available(&item.bot_id)?;
            if item.kind == "report" {
                ensure!(
                    bot.engine == "codex",
                    tr(
                        "Choose a Bot that uses Codex to give the report.",
                        "请指定使用 Codex 的汇报人"
                    )
                );
            }
        }
        if timing || change.op == "resume" {
            item.next_at = item.next(Utc::now())?;
        }
        Ok(item)
    }

    pub(super) fn apply_schedule(
        &mut self,
        change: &ScheduleChange,
        preview: &Schedule,
        engines: &[String],
    ) -> Result<()> {
        let mut plan = self.preview_schedule(change)?;
        ensure!(
            preview.same_plan(&plan) && preview.enabled == plan.enabled,
            tr(
                "The schedule changed. Review and confirm it again.",
                "安排已变化，请重新确认"
            )
        );
        let creating = change.op == "create";
        if plan.enabled && change.op != "cancel" && plan.kind != "digest" {
            ensure!(
                engines.contains(&self.available(&plan.bot_id)?.engine),
                tr(
                    "Enable the assigned Bot’s runtime first.",
                    "请先启用负责人的运行方式"
                )
            );
        }
        if creating {
            plan.id = preview.id.clone();
            self.schedules.push(plan.clone());
        } else {
            ensure!(
                plan.id == preview.id,
                tr("The schedule has changed.", "安排已变更")
            );
            let index = self
                .schedules
                .iter()
                .position(|s| s.id == plan.id)
                .context(tr("The schedule was cancelled.", "安排已取消"))?;
            if change.op == "cancel" {
                self.schedules.remove(index);
            } else {
                self.schedules[index] = plan.clone();
            }
        }
        self.schedule_changed(&plan.id);
        self.event(
            None,
            Some(&plan.bot_id),
            &format!("schedule.{}", change.op),
            &plan.text,
        );
        Ok(())
    }

    fn schedule_changed(&mut self, id: &str) {
        self.schedule_revision += 1;
        let current = self.schedules.iter().find(|s| s.id == id);
        for p in &mut self.proposals {
            if p.status == "pending"
                && p.schedule_preview.as_ref().is_some_and(|s| {
                    s.id == id || current.is_some_and(|active| active.same_plan(s))
                })
            {
                p.status = "outdated".into();
            }
        }
        // Revoke outstanding reports for this rule. Existing assigned goals
        // retain the usual explicit pause/cancel controls.
        let prefix = format!("schedule:{id}:");
        for a in &mut self.attempts {
            if a.report() && a.live() && a.client_id.starts_with(&prefix) {
                a.stop(
                    "cancelled",
                    tr("The reporting schedule has changed.", "汇报安排已变更"),
                );
            }
        }
    }

    pub fn schedule(&mut self, method: &str, p: &Value) -> Result<()> {
        if method == "schedule.create" {
            let bot_id = required(p, "bot_id", 128)?;
            self.available(bot_id)?;
            let interval = p["every_minutes"]
                .as_i64()
                .context(tr("Enter the interval between runs.", "请输入执行间隔"))?;
            ensure!(
                (1..=525600).contains(&interval),
                tr(
                    "Choose an interval from 1 to 525600 minutes.",
                    "执行间隔无效"
                )
            );
            let kind = required(p, "kind", 20)?;
            ensure!(
                matches!(kind, "goal" | "digest"),
                tr("Invalid schedule type.", "无效计划类型")
            );
            let text = p["text"].as_str().unwrap_or_default().trim();
            bounded(text, 16000)?;
            ensure!(
                kind == "digest" || !text.is_empty(),
                tr("Describe the assignment.", "请填写交办内容")
            );
            let next = match p["next_at"].as_str() {
                Some(time) => time.parse::<chrono::DateTime<Utc>>()?,
                None => Utc::now() + chrono::Duration::minutes(interval),
            };
            let id = new_id();
            self.schedules.push(Schedule {
                id: id.clone(),
                bot_id: bot_id.into(),
                text: text.into(),
                every_minutes: interval,
                kind: kind.into(),
                next_at: next.to_rfc3339(),
                enabled: true,
                ..Default::default()
            });
            self.schedule_changed(&id);
        } else {
            let id = required(p, "schedule_id", 128)?;
            let s = self
                .schedules
                .iter_mut()
                .find(|s| s.id == id)
                .context(tr("Schedule not found.", "找不到计划"))?;
            if method == "schedule.delete" {
                self.schedules.retain(|s| s.id != id)
            } else {
                let enabled = p["enabled"].as_bool().context(tr(
                    "Specify whether the schedule is enabled.",
                    "缺少计划开关",
                ))?;
                if !s.enabled && enabled {
                    s.next_at = s.next(Utc::now())?;
                }
                s.enabled = enabled;
            }
            self.schedule_changed(id);
        }
        Ok(())
    }

    pub fn scheduled(&mut self) -> Result<bool> {
        self.scheduled_at(Utc::now())
    }

    pub(super) fn scheduled_at(&mut self, time: DateTime<Utc>) -> Result<bool> {
        if !self.settings.enabled {
            return Ok(false);
        }
        let mut changed = self.ring_calls(time)?;
        for s in self.schedules.clone().iter().filter(|s| s.enabled) {
            if s.next_at.parse::<chrono::DateTime<Utc>>()? > time {
                continue;
            }
            if s.kind == "reminder" {
                if self.available(&s.bot_id).is_err() {
                    continue;
                }
                self.schedules.retain(|item| item.id != s.id);
                self.schedule_changed(&s.id);
                let text = localized!("Reminder: {}", "提醒：{}", s.text);
                self.push_message(
                    &s.bot_id,
                    None,
                    "bot",
                    &text,
                    &format!("schedule:{}:once", s.id),
                );
                self.event(None, Some(&s.bot_id), "digest", &text);
                changed = true;
                continue;
            }
            changed = true;
            let entry = self.schedules.iter_mut().find(|x| x.id == s.id).unwrap();
            entry.next_at = s.next(time)?;
            if self.available(&s.bot_id).is_err() {
                continue;
            }
            let key = format!("schedule:{}:{}", s.id, s.next_at);
            if s.kind == "digest" {
                let report = self
                    .goals
                    .iter()
                    .rev()
                    .take(12)
                    .map(|g| {
                        format!(
                            "- {} · {} · {}",
                            g.title,
                            self.bot(&g.owner_id)
                                .map(|b| b.name.as_str())
                                .unwrap_or(tr("Archived", "已归档")),
                            clip(&g.summary, 200)
                        )
                    })
                    .collect::<Vec<_>>();
                let count = self.pending_count();
                let pending = if english() {
                    match count {
                        0 => "No decisions pending.".to_owned(),
                        1 => "1 decision pending.".to_owned(),
                        _ => format!("{count} decisions pending."),
                    }
                } else {
                    format!("待决定 {count} 项")
                };
                let text = format!(
                    "{}\n{}\n{pending}",
                    if s.text.is_empty() {
                        tr("Project update", "项目简报")
                    } else {
                        &s.text
                    },
                    if report.is_empty() {
                        tr("No goals yet.", "暂无目标").into()
                    } else {
                        report.join("\n")
                    },
                );
                self.push_message(&s.bot_id, None, "bot", &text, &key);
                self.event(None, Some(&s.bot_id), "digest", &text);
            } else if s.kind == "report" {
                let prefix = format!("schedule:{}:", s.id);
                if self
                    .attempts
                    .iter()
                    .any(|a| a.live() && a.client_id.starts_with(&prefix))
                {
                    continue;
                }
                if self.available(&s.bot_id)?.engine != "codex"
                    || self.attempts.iter().filter(|a| a.live()).count() >= 200
                {
                    self.event(
                        None,
                        Some(&s.bot_id),
                        "failed",
                        tr("Report skipped because the Bot does not use Codex or the queue is full.", "汇报人未使用 Codex 或队列已满，已跳过本次汇报"),
                    );
                    continue;
                }
                self.queue(Attempt {
                    kind: "dialog".into(),
                    bot_id: s.bot_id.clone(),
                    client_id: key,
                    instruction: s.text.clone(),
                    ..Default::default()
                });
            } else if !self
                .goals
                .iter()
                .any(|g| !g.closed() && g.client_id.starts_with(&format!("schedule:{}:", s.id)))
            {
                // Do not let a full queue roll back the scheduler tick and
                // prevent existing work from ever starting.
                if self.attempts.iter().filter(|a| a.live()).count() >= 200 {
                    self.event(
                        None,
                        Some(&s.bot_id),
                        "failed",
                        tr(
                            "The queue is full. This scheduled assignment was skipped.",
                            "队列已满，已跳过本次定时交办",
                        ),
                    );
                    continue;
                }
                self.send(
                    &json!({"text":s.text,"bot_id":s.bot_id,"client_id":key}),
                    true,
                )?;
            }
        }
        Ok(changed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;

    fn local(year: i32, month: u32, day: u32, hour: u32, minute: u32) -> DateTime<Utc> {
        Local
            .with_ymd_and_hms(year, month, day, hour, minute, 0)
            .earliest()
            .unwrap()
            .with_timezone(&Utc)
    }

    #[test]
    fn calendar_anchors_after_sleep_and_daylight_offset_changes() {
        let mut plan = Schedule {
            time: Some("09:00".into()),
            weekdays: vec![1],
            ..Default::default()
        };
        let next = |s: &Schedule, t| s.next(t).unwrap().parse::<DateTime<Utc>>().unwrap();
        // The intervening Sundays change the UTC offset in America/Toronto.
        for (m, d, m2, d2) in [(3, 2, 3, 9), (10, 26, 11, 2)] {
            let monday = local(2026, m, d, 9, 0);
            assert_eq!(next(&plan, monday - Duration::seconds(1)), monday);
            assert_eq!(next(&plan, monday), local(2026, m2, d2, 9, 0));
            assert_eq!(
                next(&plan, monday + Duration::days(3)),
                local(2026, m2, d2, 9, 0)
            );
        }
        plan.weekdays = vec![1, 2, 3, 4, 5];
        assert_eq!(
            next(&plan, local(2026, 12, 11, 13, 0)),
            local(2026, 12, 14, 9, 0)
        );
        plan.weekdays.clear();
        assert_eq!(
            next(&plan, local(2026, 12, 11, 13, 0)),
            local(2026, 12, 12, 9, 0)
        );
    }

    #[test]
    fn legacy_interval_stays_readable_and_disabled_does_not_run() {
        let rule: Schedule = serde_json::from_value(json!({
            "id":"old","bot_id":"old-bot","kind":"digest","next_at":"2021-01-01T00:00:00Z",
            "text":"简报","enabled":false,"every_minutes":90
        }))
        .unwrap();
        let time = local(2026, 12, 12, 9, 0);
        assert_eq!(
            rule.next(time).unwrap(),
            (time + Duration::minutes(90)).to_rfc3339()
        );
        let mut t = Team {
            schedules: vec![rule],
            ..Default::default()
        };
        assert!(!t.scheduled_at(time).unwrap());
    }

    #[test]
    fn invalid_rule_and_foreign_targets_are_rejected() {
        let mut t = Team::default();
        t.template(
            &json!({"template":"solo","engine":"codex"}),
            None,
            &["codex".into()],
        )
        .unwrap();
        let valid = json!({"op":"create","bot_id":t.bots[0].id,"kind":"report","time":"09:00","weekdays":[1],"instruction":"进度"});
        for (field, value) in [
            ("bot_id", json!("missing")),
            ("time", json!("24:00")),
            ("time", json!("9:0")),
            ("weekdays", json!([0])),
            ("weekdays", json!([1, 1])),
            ("weekdays", json!([8])),
            ("every_minutes", json!(10)),
            ("instruction", json!(" ")),
            ("kind", json!("other")),
            ("schedule_id", json!("foreign")),
        ] {
            let mut invalid = valid.clone();
            invalid[field] = value;
            assert!(t
                .preview_schedule(&serde_json::from_value(invalid).unwrap())
                .is_err());
        }
        let rule = t
            .preview_schedule(&serde_json::from_value(valid.clone()).unwrap())
            .unwrap();
        let due = rule
            .next_at
            .parse::<DateTime<Utc>>()
            .unwrap()
            .with_timezone(&Local);
        assert_eq!(
            (due.weekday().number_from_monday(), due.hour(), due.minute()),
            (1, 9, 0)
        );
        t.schedules.push(rule);
        assert!(t
            .preview_schedule(&serde_json::from_value(valid).unwrap())
            .is_err());
        assert!(t
            .preview_schedule(
                &serde_json::from_value(json!({"op":"cancel","schedule_id":"another-project"}))
                    .unwrap()
            )
            .is_err());
    }
}
