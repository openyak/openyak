//! Voice and read-only worker turns share a room transcript, never a private chat.
use super::*;
use chrono::{DateTime, Datelike, Duration, Local};

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct LiveTurn {
    pub call_id: String,
    pub mode: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Seat {
    pub bot_id: String,
    pub from: usize,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Line {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub voice_id: Option<String>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub interrupted: bool,
    pub bot_id: Option<String>,
    pub name: String,
    pub text: String,
    pub at: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Plan {
    id: String,
    topic: String,
    time: String,
    repeat: String,
    ids: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Call {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub organizer_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub invitation_id: Option<String>,
    #[serde(default)]
    pub plan: Option<Plan>,
    pub id: String,
    pub topic: String,
    pub at: DateTime<Utc>,
    pub repeat: String,
    pub status: String,
    pub members: Vec<Seat>,
    pub lines: Vec<Line>,
    pub hands: Vec<Line>,
    pub minutes: Option<Line>,
    pub review: Option<Line>,
    pub confirmed: bool,
}

impl Call {
    pub fn due(&self) -> Option<i64> {
        match self.status.as_str() {
            "scheduled" => Some(self.at.timestamp_millis()),
            "ringing" => Some((self.at + Duration::minutes(2)).timestamp_millis()),
            _ => None,
        }
    }

    fn join(&mut self, ids: &[Value], team: &Team, engines: &[String]) -> Result<()> {
        ensure!(
            !ids.is_empty() && self.members.len() + ids.len() <= 32,
            tr("Select 1–32 members.", "请选择 1 到 32 位成员")
        );
        for id in ids {
            let b = team.available(id.as_str().unwrap_or_default())?;
            ensure!(
                engines.contains(&b.engine) && !self.members.iter().any(|s| s.bot_id == b.id),
                tr(
                    "Member unavailable or already invited.",
                    "成员不可用或已在通话中"
                )
            );
            self.members.push(Seat {
                bot_id: b.id.clone(),
                from: self.lines.len(),
            });
        }
        Ok(())
    }

    // Voice and worker replies spend the same turn budget. A late invitation
    // neither reveals the existing question nor extends the current round.
    fn can_reply(&self, actor: &str) -> bool {
        let Some(start) = self.lines.iter().rposition(|l| l.bot_id.is_none()) else {
            return false;
        };
        let replies = &self.lines[start + 1..];
        let audience = self.members.iter().filter(|seat| seat.from <= start);
        replies.last().is_some_and(|line| {
            !line.interrupted && line.bot_id.as_deref().is_some_and(|id| id != actor)
        }) && audience.clone().any(|seat| seat.bot_id == actor)
            && replies.len() < audience.count() + 2
            && replies
                .iter()
                .filter(|line| line.bot_id.as_deref() == Some(actor))
                .count()
                < 2
    }
}

impl Team {
    pub(super) fn ring_calls(&mut self, time: DateTime<Utc>) -> Result<bool> {
        let mut changed = false;
        let mut next = vec![];
        let mut ring = false;
        for c in &mut self.calls {
            if !c.due().is_some_and(|d| d <= time.timestamp_millis()) {
                continue;
            }
            changed = true;
            if c.repeat != "once" {
                let date = c.at.with_timezone(&Local);
                let rule = Schedule {
                    time: Some(date.format("%H:%M").to_string()),
                    weekdays: if c.repeat == "weekly" {
                        vec![date.weekday().number_from_monday() as u8]
                    } else {
                        vec![]
                    },
                    ..Default::default()
                };
                let mut following = c.clone();
                following.id = new_id();
                following.at = rule.next(time)?.parse()?;
                next.push(following);
                c.repeat = "once".into();
            }
            c.status = if time >= c.at + Duration::minutes(2) {
                "missed"
            } else {
                ring = true;
                "ringing"
            }
            .into();
        }
        self.calls.extend(next);
        if ring {
            self.event(None, None, "call", tr("Incoming team call", "团队来电"))
        }
        Ok(changed)
    }

    fn call_busy(&self, id: &str) -> bool {
        self.attempts
            .iter()
            .any(|a| a.live() && a.call.as_ref().is_some_and(|turn| turn.call_id == id))
    }

    pub(super) fn call(&mut self, p: &Value, engines: &[String]) -> Result<()> {
        let op = required(p, "op", 32)?;
        let ids = || {
            p["members"]
                .as_array()
                .context(tr("Choose participants.", "请选择参会人"))
        };
        let free = !self.calls.iter().any(|c| c.status == "live");
        let enabled = self.settings.enabled;
        let ready = tr("Finish the current call first.", "请先结束当前通话");
        let invalid = tr(
            "This call has changed. Open it again.",
            "通话状态已变化，请重新打开",
        );
        let timing = |scheduled: bool| -> Result<(DateTime<Utc>, String)> {
            let at = if scheduled {
                required(p, "at", 64)?.parse::<DateTime<Utc>>()?
            } else {
                Utc::now()
            };
            ensure!(
                !scheduled || at > Utc::now(),
                tr("Choose a future time.", "请选择未来时间")
            );
            let repeat = p["repeat"].as_str().unwrap_or("once");
            ensure!(
                repeat == "once" || scheduled && matches!(repeat, "daily" | "weekly"),
                invalid
            );
            Ok((at, repeat.into()))
        };
        if op == "start" {
            ensure!(enabled, tr("Enable the team first.", "请先启用团队"));
            let id = required(p, "call_id", 128)?;
            if self.calls.iter().any(|c| c.id == id) {
                return Ok(());
            }
            let scheduled = !p["at"].is_null();
            ensure!(scheduled || free, ready);
            let (at, repeat) = timing(scheduled)?;
            let mut c = Call {
                organizer_id: None,
                invitation_id: None,
                id: id.into(),
                plan: None,
                topic: required(p, "topic", 200)?.into(),
                at,
                repeat,
                status: if scheduled { "scheduled" } else { "live" }.into(),
                members: vec![],
                lines: vec![],
                hands: vec![],
                minutes: None,
                review: None,
                confirmed: false,
            };
            c.join(ids()?, self, engines)?;
            if let Some(plan_id) = option_id(p, "plan_id")? {
                let source = self
                    .calls
                    .iter_mut()
                    .find(|other| other.plan.as_ref().is_some_and(|plan| plan.id == plan_id))
                    .context(invalid)?;
                ensure!(scheduled, invalid);
                source.plan = None;
            }
            self.calls.push(c);
            return Ok(());
        }
        let id = required(p, "call_id", 128)?;
        let i = self
            .calls
            .iter()
            .position(|c| c.id == id)
            .context(invalid)?;
        let mut c = self.calls[i].clone();
        let live = c.status == "live";
        let ended = c.status == "ended";
        let busy = self.call_busy(id);
        // A calendar edit or cancellation belongs to the displayed occurrence.
        // History deletion has no expected_at and keeps its existing semantics.
        if op == "reschedule" || (op == "delete" && p.get("expected_at").is_some()) {
            ensure!(
                c.status == "scheduled"
                    && required(p, "expected_at", 64)?.parse::<DateTime<Utc>>()? == c.at,
                invalid
            );
        }
        match op {
            "reschedule" if enabled && !busy => {
                (c.at, c.repeat) = timing(true)?;
                c.topic = required(p, "topic", 200)?.into();
                c.members.clear();
                c.join(ids()?, self, engines)?;
            }
            "answer" if enabled && matches!(c.status.as_str(), "ringing" | "missed") => {
                ensure!(free, ready);
                c.status = "live".into();
                c.at = Utc::now();
            }
            "later" if c.status == "ringing" => {
                c.at = Utc::now() + Duration::minutes(10);
                c.status = "scheduled".into();
            }
            "decline" if c.status == "ringing" => c.status = "missed".into(),
            "delete" if !live && !busy => {
                self.calls.remove(i);
                return Ok(());
            }
            "invite" if live && enabled && !busy => c.join(ids()?, self, engines)?,
            "end" | "stop" if live || busy => {
                for a in self
                    .attempts
                    .iter_mut()
                    .filter(|a| a.live() && a.call.as_ref().is_some_and(|turn| turn.call_id == id))
                {
                    a.stop("cancelled", tr("Call interrupted.", "通话发言已停止"));
                }
                if op == "end" && live {
                    c.status = "ended".into();
                    c.hands.clear();
                }
            }
            "confirm" if ended && !busy && !c.confirmed && c.minutes.is_some() => {
                if let Some(s) = p["text"].as_str() {
                    ensure!(!s.trim().is_empty(), invalid);
                    bounded(s, 8000)?;
                    c.minutes.as_mut().unwrap().text = s.trim().into();
                }
                c.confirmed = true
            }
            // The WebRTC model already answered. Only the first speaker brings
            // a new owner question. Neither path runs tools or executes plans.
            "voice" | "voice_reply" if live && enabled => {
                let key = required(p, "client_id", 100)?;
                if c.lines.iter().any(|l| l.voice_id.as_deref() == Some(key)) {
                    return Ok(());
                }
                let actor = required(p, "bot_id", 128)?;
                let b = self.available(actor)?;
                ensure!(
                    !busy
                        && c.lines.len() < 500
                        && p["offset"].as_u64() == Some(c.lines.len() as u64)
                        && p["revision"].as_u64() == Some(b.revision)
                        && b.engine == "codex"
                        && b.model.is_empty()
                        && engines.contains(&b.engine)
                        && c.members.iter().any(|m| m.bot_id == actor),
                    invalid
                );
                let interrupted = match p.get("interrupted") {
                    Some(value) => value.as_bool().context(invalid)?,
                    None => false,
                };
                let reply = p["reply"].as_str().context(invalid)?.trim();
                ensure!(!reply.is_empty() || (op == "voice" && interrupted), invalid);
                bounded(reply, 8000)?;
                if op == "voice_reply" {
                    ensure!(c.can_reply(actor), invalid);
                } else {
                    c.lines.push(Line {
                        bot_id: None,
                        voice_id: Some(key.into()),
                        interrupted: false,
                        name: tr("Owner", "老板").into(),
                        text: required(p, "text", 4000)?.into(),
                        at: now(),
                    });
                }
                c.hands.retain(|l| l.bot_id.as_deref() != Some(actor));
                if !reply.is_empty() {
                    c.lines.push(Line {
                        bot_id: Some(actor.into()),
                        voice_id: Some(key.into()),
                        interrupted,
                        name: b.name.clone(),
                        text: if interrupted {
                            format!("{}…", clip(reply, 7999))
                        } else {
                            reply.into()
                        },
                        at: now(),
                    });
                }
            }
            "say" | "respond" | "minutes" | "review" | "poll" | "plan" if enabled => {
                let client = format!("live:{}", required(p, "client_id", 100)?);
                if self.attempts.iter().any(|a| a.client_id == client) {
                    return Ok(());
                }
                let interrupt = live
                    && op == "say"
                    && busy
                    && self.attempts.iter().any(|a| {
                        a.live()
                            && p["interrupt_id"].as_str() == Some(a.id.as_str())
                            && a.call.as_ref().is_some_and(|turn| {
                                turn.call_id == id
                                    && matches!(turn.mode.as_str(), "say" | "respond" | "poll")
                            })
                    });
                ensure!(
                    !busy || interrupt,
                    tr("Wait for the reply or interrupt it.", "请等待回答或先打断")
                );
                let actor = required(p, "bot_id", 128)?;
                let b = self.available(actor)?;
                ensure!(
                    engines.contains(&b.engine) && c.members.iter().any(|m| m.bot_id == actor),
                    invalid
                );
                ensure!(
                    self.attempts.iter().filter(|a| a.live()).count() < 200,
                    tr("Queue full.", "队列已满")
                );
                match op {
                    "say" | "plan" if live => {
                        if op == "plan" {
                            c.plan = None;
                        }
                        ensure!(
                            c.lines.len() < 500,
                            tr("Start a new call to continue.", "请另开通话继续")
                        );
                        c.hands.retain(|l| l.bot_id.as_deref() != Some(actor));
                        c.lines.push(Line {
                            voice_id: None,
                            interrupted: false,
                            bot_id: None,
                            name: tr("Owner", "老板").into(),
                            text: required(p, "text", 4000)?.into(),
                            at: now(),
                        });
                    }
                    "respond" if live => {
                        ensure!(
                            c.lines.len() < 500
                                && p["offset"].as_u64() == Some(c.lines.len() as u64)
                                && c.can_reply(actor),
                            invalid
                        );
                        c.hands.retain(|l| l.bot_id.as_deref() != Some(actor));
                    }
                    "poll" if live && !c.lines.is_empty() => {
                        c.hands.retain(|l| l.bot_id.as_deref() != Some(actor))
                    }
                    "minutes" if ended && !c.lines.is_empty() && !c.confirmed => {}
                    "review"
                        if ended
                            && !c.confirmed
                            && c.minutes
                                .as_ref()
                                .is_some_and(|l| l.bot_id.as_deref() != Some(actor)) => {}
                    _ => bail!(invalid),
                }
                if interrupt {
                    for a in self.attempts.iter_mut().filter(|a| {
                        a.live() && a.call.as_ref().is_some_and(|turn| turn.call_id == id)
                    }) {
                        a.stop("cancelled", tr("Call interrupted.", "通话发言已停止"));
                    }
                }
                self.queue(Attempt {
                    kind: "dialog".into(),
                    bot_id: actor.into(),
                    client_id: client,
                    call: Some(LiveTurn {
                        call_id: id.into(),
                        mode: op.into(),
                    }),
                    ..Default::default()
                });
            }
            _ => bail!(invalid),
        }
        self.calls[i] = c;
        Ok(())
    }

    pub(super) fn call_prompt(
        &self,
        a: &Attempt,
        turn: &LiveTurn,
        boundary: &str,
    ) -> Result<String> {
        let c = self
            .calls
            .iter()
            .find(|c| c.id == turn.call_id)
            .context("Missing call")?;
        let b = self.available(&a.bot_id)?;
        let seat = c
            .members
            .iter()
            .find(|s| s.bot_id == b.id)
            .context("Not in call")?;
        // Only summarize the common interval. A later reviewer cannot learn
        // anything said before joining, even via the minutes.
        let from = if turn.mode == "minutes" || turn.mode == "review" {
            c.members.iter().map(|s| s.from).max().unwrap_or(0)
        } else {
            seat.from
        };
        let mut budget = 32000;
        let mut lines = vec![];
        for (i, l) in c.lines.iter().enumerate().skip(from).rev() {
            if budget == 0 {
                break;
            }
            let text = clip(&l.text, budget);
            budget -= text.chars().count();
            lines.push(json!({"n":i+1,"speaker":l.name,"owner":l.bot_id.is_none(),"text":text}));
        }
        lines.reverse();
        let instruction=match turn.mode.as_str(){
            "plan"=>tr("Draft a meeting only. Use local_now for relative dates. Return only JSON with topic, time (YYYY-MM-DDTHH:MM local), repeat (once, daily or weekly) and members (array of exact names from roster). If information is missing ask one plain-text question. Do not claim to have scheduled anything.","根据 local_now 和最后的请求拟定会议。仅返回 JSON，字段为 topic、time（本机 YYYY-MM-DDTHH:MM）、repeat（once、daily 或 weekly）、members（roster 中的成员姓名数组）。缺少必要信息时只用一句话追问。不得声称已预约。"),
            "minutes"=>tr("Draft concise minutes from these lines only. Cite line numbers. Separate owner decisions, corrections, open questions and proposed tasks. Never infer approval.","只根据以下发言整理纪要，标出发言序号。区分老板决议、更正、未决问题与建议行动，不能把讨论当作授权。"),
            "review"=>tr("Privately check draft minutes against these lines. Identify discrepancies and suggest corrections, citing line numbers.","私下对照发言核对纪要，指出分歧、建议修订和原话序号。"),
            "poll"=>tr("Would you raise your hand about a new risk or contradiction? Return one short reason or exactly PASS.","是否有新风险或矛盾需要举手？只写一句举手理由，没有则只输出 PASS。"),
            "respond"=>tr("You have the floor. Respond directly to the preceding participant in light of the owner's question. Answer a question addressed to you or add one distinct point from your role. One or two spoken sentences, in the owner's language. Do not repeat others. If another participant is needed, address them by name here. Never ask the owner to relay a message or promise a private follow-up.","轮到你发言。结合老板的问题，直接回应上一位参会者，回答对方的提问或从你的岗位补充一个不同的观点。用老板使用的语言，说一两句。不重复他人。需要其他成员时当场点名提问，不能让老板代传或声称会私下联系。"),
            _=>tr("Answer the owner's last question aloud in one or two short sentences. Speak only for yourself. Colleagues are in the room. Ask them directly by name, never promise to contact them later.","用一两句适合朗读的短句回答老板最后的问题。只代表自己，同事就在会中，需要时直接点名提问，不要让老板代传或承诺稍后联系。"),
        };
        let progress:Vec<_>=self.goals.iter().rev().filter(|g|g.owner_id==b.id&&!g.client_id.starts_with("external:")).take(5)
            .map(|g|json!({"title":g.title,"status":g.status,"summary":clip(&g.summary,400),"updated":g.updated_at})).collect();
        let mut data = json!({"bot":{"name":b.name,"role":b.role,"responsibilities":b.brief},"topic":c.topic,
            "shared_brief":self.project_brief,"your_progress":progress,"lines":lines,"earlier_lines_omitted":lines.len()<c.lines.len()-from,
            "draft":if turn.mode=="review"{c.minutes.as_ref()}else{None}});
        if matches!(turn.mode.as_str(), "say" | "respond") {
            data["participants"] = json!(c
                .members
                .iter()
                .filter_map(|s| self.bots.iter().find(|b| b.id == s.bot_id))
                .map(|b| json!({"name": b.name, "role": b.role}))
                .collect::<Vec<_>>());
        }
        if turn.mode == "plan" {
            data["local_now"] = json!(Local::now().to_rfc3339());
            data["roster"] = json!(self
                .bots
                .iter()
                .filter(|b| !b.archived && !b.paused)
                .map(|b| json!({"name":b.name,"role":b.role}))
                .collect::<Vec<_>>());
        }
        Ok(format!("{boundary}\n{instruction}\n{data}"))
    }

    pub(super) fn call_reply(&mut self, a: &Attempt, turn: &LiveTurn, text: &str) -> Result<()> {
        let name = self.available(&a.bot_id)?.name.clone();
        let c = self
            .calls
            .iter_mut()
            .find(|c| c.id == turn.call_id)
            .context("Missing call")?;
        let mut line = Line {
            voice_id: None,
            interrupted: false,
            bot_id: Some(a.bot_id.clone()),
            name,
            text: clip(text.trim(), 8000),
            at: now(),
        };
        match turn.mode.as_str() {
            "plan" if c.status == "live" => {
                let raw = text
                    .trim()
                    .trim_start_matches("```json")
                    .trim_start_matches("```")
                    .trim_end_matches("```")
                    .trim();
                if raw.starts_with('{') {
                    let value: Value = serde_json::from_str(raw)?;
                    let time = required(&value, "time", 16)?;
                    chrono::NaiveDateTime::parse_from_str(time, "%Y-%m-%dT%H:%M")?;
                    let repeat = required(&value, "repeat", 10)?;
                    ensure!(
                        matches!(repeat, "daily" | "weekly" | "once"),
                        "Invalid repeat"
                    );
                    let topic = required(&value, "topic", 200)?;
                    let mut ids = vec![];
                    for member in value["members"]
                        .as_array()
                        .context("Missing participants")?
                    {
                        let matches: Vec<_> = self
                            .bots
                            .iter()
                            .filter(|b| {
                                !b.paused && !b.archived && member.as_str() == Some(b.name.as_str())
                            })
                            .collect();
                        if matches.len() == 1 && !ids.contains(&matches[0].id) {
                            ids.push(matches[0].id.clone())
                        } else {
                            bail!("Check meeting participants")
                        }
                    }
                    ensure!(
                        !ids.is_empty() && ids.len() <= 32,
                        "Check meeting participants"
                    );
                    c.plan = Some(Plan {
                        id: new_id(),
                        topic: topic.into(),
                        time: time.into(),
                        repeat: repeat.into(),
                        ids,
                    });
                    line.text=localized!("I drafted a meeting for {time}. Check the time and participants before confirming.","已拟好 {time} 的会议草案，请核对时间和参会人后确认。");
                }
                c.lines.push(line)
            }
            "say" | "respond" if c.status == "live" => c.lines.push(line),
            "poll" if c.status == "live" => {
                if !line.text.eq_ignore_ascii_case("PASS") {
                    c.hands.push(line)
                }
            }
            "minutes" if c.status == "ended" => {
                c.minutes = Some(line);
                c.review = None
            }
            "review" if c.status == "ended" => c.review = Some(line),
            _ => bail!("Call is closed"),
        }
        Ok(())
    }
}
