//! The owner can ask the secretary to invite the team in a private message.
//! Resolve explicit commands locally, independently of anyone's worker queue.
//! No generated response or other agent's message can authorize an invitation.
use super::*;
use chrono::{DateTime, Datelike, Duration, Local, NaiveDate, TimeZone};
use regex_automata::meta::Regex;
use std::sync::LazyLock;

macro_rules! pattern {
    ($pattern:literal) => {{
        static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new($pattern).unwrap());
        &*RE
    }};
}

// Only an immediately following reply in the same private thread may fill in
// missing slots. Don't store any private conversation in a calendar entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub(super) struct Question {
    client_id: String,
    org_revision: u64,
    asked: DateTime<Utc>,
    // At most the short meeting request, never general chat history.
    command: String,
    topic: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum When {
    Now,
    At(DateTime<Utc>, &'static str),
    Unclear,
}

fn explicit_request(s: &str) -> bool {
    let meeting = pattern!(
        r"开(?:一?个|一下)?会|(?:拉|约|来|安排)(?:一?个|一下)?会|会议|全员会|例会|早会|晨会|组会|评审会|一个会|meeting|all[- ]hands|(?:team|conference|video|a) call|stand-?up|sync[- ]?up"
    );
    let command = pattern!(
        r"召[集开]|开(?:一?个|一下)?会|开全员|开例会|拉|约个会|约一个会|发起|组织|安排|预[约定订]|邀请|叫上|来一?个|(?:^| )(?:start|arrange|invite|organize|set up|schedule|book|convene|hold|call|let['’]?s|have) "
    );
    meeting.is_match(s) && command.is_match(s) &&
        !pattern!(r"会议安排|开会安排|发给我|告诉我|安排好了吗|安排了吗|怎么看|情况|进展|进度|你觉得|开过|已经|查询|查一下|会议[的]?(?:内容|主题|时间|要求|名单)|meeting schedule|invite list|send me|where |can i |did |can we |why |agenda|discuss whether").is_match(s)
}

fn discussion(s: &str) -> bool {
    s.contains(['\n', '\r', '“', '”', '"', '`', '「']) ||
    pattern!(r"不|别|取消|暂缓|暂停|改[到成期]|推迟|延[后期]|如果|假如|建议|可能|是否|什么时候|怎么|如何|为什么|会[议]?(?:记录|纪要|总结|邀请函)|提醒|草[案稿]|写一|转告|例如|比如|测试一下|功能|需求|除了?|只[有邀]|会议方案|过去|原来|应该|说过|转述|翻译|提到|进度|进展|状态"
    ).is_match(s) ||
    pattern!(
        r"(?:^|[^a-z])(?:no|not|never|don['’]?t|cannot|cancel|except|exclude|excluding|without|only|postpone|move|reschedule|if|whether|why|how|what|when|should|could we|would we|maybe|draft|write|remind|reminder|meeting minutes|minutes of|summary|example|feature|implement|suggest|translate|explain|already|scheduled|status|progress|update|check|consider|about to)(?:$|[^a-z])").is_match(s)
}

fn number(s: &str) -> Option<u32> {
    if let Ok(n) = s.parse() {
        return Some(n);
    }
    let digit = |c: char| match c {
        '两' => Some(2),
        '〇' => Some(0),
        c => "零一二三四五六七八九"
            .chars()
            .position(|k| k == c)
            .map(|n| n as u32),
    };
    let digits = |s: &str| s.chars().try_fold(0u32, |n, c| Some(n * 10 + digit(c)?));
    if let Some((a, b)) = s.split_once('十') {
        return Some(10 * if a.is_empty() { 1 } else { digits(a)? } + digits(b)?);
    }
    digits(s)
}

fn timing(s: &str, now: DateTime<Utc>) -> When {
    let today = now.with_timezone(&Local).date_naive();
    if s.contains("半小时后") || s.contains("in half an hour") {
        return When::At(now + Duration::minutes(30), "once");
    }
    let relative =
        pattern!(r"([0-9零〇一二两三四五六七八九十]{1,4}) *(分钟|小时|minutes?|mins?|hours?|hrs?)")
            .find(s);
    if let Some(m) = relative {
        let amount = &s[m.start()..m.end()];
        let Some(n) = number(
            amount.trim_end_matches(|c: char| " 分钟小时".contains(c) || c.is_ascii_alphabetic()),
        ) else {
            return When::Unclear;
        };
        let later = s[m.end()..].trim_start().starts_with("后") || s[..m.start()].ends_with("in ");
        if !later || n == 0 || n > 1440 {
            return When::Unclear;
        }
        let minutes = if amount.contains("小时") || amount.contains('h') {
            n * 60
        } else {
            n
        };
        return When::At(now + Duration::minutes(minutes.into()), "once");
    }
    let recurrence = if pattern!(r"每天|每日|daily|every day").is_match(s) {
        "daily"
    } else if pattern!(r"每周|每星期|weekly|every (?:week|mon|tue|wed|thu|fri|sat|sun)").is_match(s)
    {
        "weekly"
    } else {
        "once"
    };
    let time = pattern!(
        r"(凌晨|早上|早晨|明早|上午|中午|下午|今晚|明晚|晚上|傍晚|at )? *([0-9一二三四五六七八九十零〇两]{1,3})(?:[:：]([0-9]{2})|[点时]([0-9零〇一二三四五六七八九十两]{1,3}|半)?分?)? *(am|pm)?"
    );
    let mut found = time.captures_iter(s).filter(|c| {
        let m = c.get_match().unwrap();
        c.get_group(1).is_some()
            || c.get_group(4).is_some()
            || c.get_group(5).is_some()
            || s[m.start()..m.end()].contains([':', '：', '点', '时'])
    });
    let Some(c) = found.next() else {
        let uncertain_time = pattern!(
            r"明天|明日|明早|明晚|后天|今晚|早上|下午|上午|中午|晚上|稍后|以后|之后|等会|待会|下周|星期|周[一二三四五六日天]|今天|[分小]时|分钟|tomorrow|later|tonight|morning|afternoon|evening|next |week|day|[0-9][-/月号]|minutes?|hours?|in a |noon"
        ).is_match(s);
        let planning = pattern!(r"预[约定订]|schedule|book ").is_match(s)
            && !pattern!(r"现在|立即|马上|now|immediately").is_match(s);
        return if recurrence != "once" || uncertain_time || planning {
            When::Unclear
        } else {
            When::Now
        };
    };
    if found.next().is_some()
        || pattern!(r"时区|美东|北京时间|(?:^| )(?:est|edt|pst|pdt|gmt|utc|et|pt)(?: |$)")
            .is_match(s)
    {
        return When::Unclear;
    }
    let group = |i| {
        c.get_group(i)
            .map(|span| &s[span.start..span.end])
            .unwrap_or("")
    };
    let Some(mut hour) = number(group(2)) else {
        return When::Unclear;
    };
    let minute = match (group(3), group(4)) {
        ("", "") => 0,
        ("", "半") => 30,
        ("", m) | (m, "") => number(m).unwrap_or(60),
        _ => return When::Unclear,
    };
    let pm = matches!(
        group(1),
        "下午" | "晚上" | "今晚" | "明晚" | "傍晚" | "中午"
    ) || group(5) == "pm";
    if pm && hour < 12 {
        hour += 12
    }
    if !pm && (group(5) == "am" || group(1) == "凌晨") && hour == 12 {
        hour = 0
    }
    if !group(5).is_empty() && number(group(2)).is_none_or(|h| h == 0 || h > 12) {
        return When::Unclear;
    }
    let weekday =
        pattern!(r"(?:周|星期)[一二三四五六日天]|(?:mon|tues|wednes|thurs|fri|satur|sun)day")
            .find(s);
    let date = if let Some(m) = pattern!(r"[0-9]{4}-[0-9]{2}-[0-9]{2}").find(s) {
        let Ok(date) = NaiveDate::parse_from_str(&s[m.start()..m.end()], "%Y-%m-%d") else {
            return When::Unclear;
        };
        date
    } else if let Some(m) = weekday {
        let name = &s[m.start()..m.end()];
        let target = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]
            .iter()
            .position(|d| name.starts_with(d))
            .or_else(|| "一二三四五六日".chars().position(|d| name.ends_with(d)))
            .unwrap_or(6) as i64;
        let diff = target - i64::from(today.weekday().num_days_from_monday());
        let offset = if s.contains("下周") || s.contains("下星期") {
            7 + diff
        } else {
            diff.rem_euclid(7)
        };
        today + Duration::days(offset)
    } else if pattern!(r"后天|day after tomorrow").is_match(s) {
        today + Duration::days(2)
    } else if pattern!(r"明天|明日|明早|明晚|tomorrow").is_match(s) {
        today + Duration::days(1)
    } else if pattern!(r"下周|下星期|下月|月[0-9]|next |[0-9][-/]").is_match(s) {
        return When::Unclear;
    } else {
        today
    };
    let Some(local) = date.and_hms_opt(hour, minute, 0) else {
        return When::Unclear;
    };
    let Some(at) = Local.from_local_datetime(&local).single() else {
        return When::Unclear;
    };
    if at <= now {
        if recurrence == "once" {
            return When::Unclear;
        }
        let Some(next) = Local
            .from_local_datetime(
                &(local + Duration::days(if recurrence == "daily" { 1 } else { 7 })),
            )
            .single()
        else {
            return When::Unclear;
        };
        return if next > now {
            When::At(next.to_utc(), recurrence)
        } else {
            When::Unclear
        };
    }
    When::At(at.to_utc(), recurrence)
}

fn everyone(s: &str) -> bool {
    pattern!(r"全员|所有[的 ]*(?:人|成员|同事|伙伴|agent|同学|团队)|团队全部|全部成员|所有.*(?:team|团队)|(?:team|团队).*所有|大家|整个团队|全体|(?:召集|和|跟|拉|叫上|邀请) *(?:团队|team)|(?:团队|team)(?:成员)?(?:一起)?开会|all[- ]hands|everyone|everybody|(?:whole|entire|all|full) (?:team|members|agents)|team meeting|team call|invite the team").is_match(s)
}

impl Team {
    fn invitees(&self, s: &str, actor: &str, engines: &[String]) -> Option<Vec<String>> {
        let active = |b: &Bot| !b.archived && !b.paused && engines.contains(&b.engine);
        if everyone(s) {
            return Some(
                self.bots
                    .iter()
                    .filter(|b| active(b))
                    .map(|b| b.id.clone())
                    .collect(),
            );
        }
        // Prefer exact names. A role must be unique within the available team.
        let mut ids = vec![];
        let mut terms = vec![];
        for b in self.bots.iter().filter(|b| !b.archived) {
            terms.push((b.name.to_lowercase(), true, b));
            terms.push((b.role.to_lowercase(), false, b));
            let aliases: &[&str] = match b.system_role.as_deref() {
                Some("lead") => &["负责人", "project lead", "team lead"],
                Some("secretary") => &["秘书", "secretary"],
                _ => match b.role.to_lowercase().as_str() {
                    "pm" | "产品经理" => &["pm", "产品经理", "product manager"],
                    "qa" | "测试" => &["qa", "测试", "tester"],
                    "developer" | "开发" => &["developer", "开发"],
                    _ => &[],
                },
            };
            terms.extend(aliases.iter().map(|name| (name.to_string(), false, b)));
        }
        terms.sort_by_key(|(name, exact, _)| std::cmp::Reverse((name.len(), *exact)));
        let mut rest = s.to_owned();
        for (term, exact, b) in &terms {
            if term.is_empty() {
                continue;
            }
            let found = rest.match_indices(term).find(|(i, _)| {
                let before = rest[..*i].chars().next_back();
                if term == "pm"
                    && rest[..*i]
                        .trim_end()
                        .ends_with(|c: char| c.is_ascii_digit())
                {
                    return false;
                }
                let after = rest[*i + term.len()..].chars().next();
                !(term.is_ascii()
                    && (before.is_some_and(|c| c.is_ascii_alphanumeric())
                        || after.is_some_and(|c| c.is_ascii_alphabetic())))
            });
            if let Some((i, _)) = found {
                if !active(b)
                    || terms.iter().any(|(other, named, bot)| {
                        term == other && exact == named && bot.id != b.id && active(bot)
                    })
                {
                    return None;
                }
                rest.replace_range(i..i + term.len(), "#");
                if !ids.contains(&b.id) {
                    ids.push(b.id.clone())
                }
            }
        }
        if ids.is_empty() && pattern!(r"跟你|和你|咱俩|with you").is_match(s) {
            ids.push(actor.into())
        }
        if ids.is_empty() {
            return None;
        }
        // Never silently drop an unknown attendee from a list.
        if pattern!(
            r"# *(?:和|跟|及|、|以及|and |with ) *[a-z一-龥]|(?:和|跟|及|、|以及|and |with ) *[a-z一-龥]{1,16} *(?:一起|开|参加|出席|,|，|$)"
        )
        .is_match(&rest)
        {
            return None;
        }
        Some(ids)
    }

    pub(super) fn invite_from_chat(&mut self, p: &Value, engines: &[String]) -> Result<bool> {
        let actor = required(p, "bot_id", 128)?;
        if self.available(actor)?.system_role.as_deref() != Some("secretary") {
            return Ok(false);
        }
        let client = required(p, "client_id", 128)?;
        let goal = option_id(p, "goal_id")?;
        if p["source"] == "external"
            || client.starts_with("external:")
            || p["hold_for_attempt_id"].is_string()
            || goal.as_deref().is_some_and(|id| {
                self.goal(id)
                    .is_ok_and(|g| g.client_id.starts_with("external:"))
            })
        {
            return Ok(false);
        }
        if self
            .messages
            .iter()
            .any(|m| m.client_id == client && m.role == "user")
        {
            // An explicit steer during an unrelated turn can be a retry of an
            // invitation. It never had a steering attempt. Verify the payload
            // before acknowledging it. All other retries go to normal send.
            if p["steer_attempt_id"].is_string()
                && self.calls.iter().any(|c| {
                    c.invitation_id.as_deref() == Some(client)
                        && c.organizer_id.as_deref() == Some(actor)
                })
            {
                self.send_request(p, false, true)?;
                return Ok(true);
            }
            return Ok(false);
        }
        ensure!(
            self.settings.enabled,
            tr("Enable the team first.", "请先启用团队")
        );
        if let Some(g) = &goal {
            self.goal(g)?;
        }
        let now = Utc::now();
        let request = required(p, "text", 16000)?;
        let previous = self.meeting_question.take();
        // Keep byte offsets stable when copying an explicitly supplied topic.
        let lower = request.to_ascii_lowercase();
        let marker =
            pattern!(r"(?:主题|议题)(?:是|为|叫|[:：]) *| about | to discuss | topic[: ]+")
                .find(&lower);
        let mut title = marker
            .map(|m| request[m.end()..].trim())
            .filter(|s| !s.is_empty())
            .map(|s| clip(s, 200));
        let mut command = lower[..marker.map_or(lower.len(), |m| m.start())]
            .trim()
            .to_string();
        if request.len() > 1200
            || request.contains(['\n', '\r'])
            || discussion(&command)
            || title.as_ref().is_some_and(|s| s.contains(['\n', '\r']))
        {
            return Ok(false);
        }
        let mut when = timing(&command, now);
        let mut ids = self.invitees(&command, actor, engines);
        if !explicit_request(&command) {
            let Some(q) = previous.filter(|q| {
                q.org_revision == self.org_revision && now - q.asked < Duration::minutes(10)
            }) else {
                return Ok(false);
            };
            let Some(last) = self.messages.iter().rev().find(|m| m.bot_id == actor) else {
                return Ok(false);
            };
            if request.len() > 160
                || last.client_id != q.client_id
                || last.role != "bot"
                || last.goal_id != goal
            {
                return Ok(false);
            }
            let old_time = timing(&q.command, now);
            let old_ids = self.invitees(&q.command, actor, engines);
            let immediate =
                pattern!(r"^(?:现在|马上|立即|now|right now)[。.!！]?$").is_match(&command);
            let clock = pattern!(r"点|[:：]|[0-9] *(?:am|pm)|明早|分钟|hours?|mins?|minutes?")
                .is_match(&command);
            if old_ids.is_none() && ids.is_none() && !clock && !immediate {
                return Ok(false);
            }
            if old_ids.is_some() && !clock && !immediate {
                return Ok(false);
            }
            let combined = format!("{} {command}", q.command);
            if combined.len() > 1200 {
                return Ok(false);
            }
            if old_time == When::Unclear {
                when = if immediate {
                    When::Now
                } else {
                    timing(&combined, now)
                };
            } else if !clock && !immediate {
                when = old_time;
            }
            ids = ids.or(old_ids);
            command = combined;
            title = title.or(q.topic);
        }
        let topic = title.as_deref().unwrap_or_else(|| {
            if everyone(&command) {
                tr("All-hands meeting", "全员会议")
            } else {
                tr("Team meeting", "团队会议")
            }
        });
        let reply = match (ids, when) {
            (None, _) | (_, When::Unclear) => {
                self.meeting_question = Some(Question {
                    client_id: client.into(),
                    org_revision: self.org_revision,
                    asked: now,
                    command,
                    topic: title,
                });
                if when == When::Unclear {
                    tr(
                        "When should I call? Please include the local date and time, or say “now”.",
                        "几点开会？请给我本地日期和时间，或者说“现在”。",
                    )
                    .into()
                } else {
                    tr(
                        "Who should I invite? You can give names or say “everyone”.",
                        "要邀请哪些人？请告诉我成员姓名，或说“全员”。",
                    )
                    .into()
                }
            }
            (Some(members), _) if members.is_empty() || members.len() > 32 => tr(
                "Please choose between 1 and 32 available members.",
                "请指定 1 到 32 名可用成员。",
            )
            .into(),
            (Some(_), When::Now)
                if self
                    .calls
                    .iter()
                    .any(|c| matches!(c.status.as_str(), "live" | "ringing")) =>
            {
                tr(
                    "A call is already open. Join it or choose a later time.",
                    "已有通话或来电，请加入当前会议或指定另一个时间。",
                )
                .into()
            }
            (Some(members), _) => {
                let (at, repeat) = match when {
                    When::At(t, r) => (Some(t), r),
                    _ => (None, "once"),
                };
                if at.is_some()
                    && self
                        .calls
                        .iter()
                        .any(|c| c.status == "scheduled" && Some(c.at) == at)
                {
                    tr("Your calendar already has a meeting at that time. Please choose another time.","这个时间已有会议，请换个时间。").into()
                } else {
                    let id = new_id();
                    self.call(&json!({"op":"start","call_id":id,"members":members,"topic":clip(topic,200),"at":at,"repeat":repeat}),engines)?;
                    let created = self.calls.last_mut().context("Missing invitation")?;
                    created.organizer_id = Some(actor.into());
                    created.invitation_id = Some(client.into());
                    let count = members.len();
                    if let Some(time) = at {
                        let date = time.with_timezone(&Local).format("%Y-%m-%d %H:%M");
                        localized!(
                            "I've invited {count} team members for {date}. I'll call you then.",
                            "已邀请 {count} 位成员参加 {date} 的会议，到时我会呼叫你。"
                        )
                    } else {
                        created.status = "ringing".into();
                        self.event(
                            None,
                            Some(actor),
                            "call",
                            tr("Incoming team call", "团队来电"),
                        );
                        localized!(
                            "I've invited {count} team members. Your call is ready.",
                            "已邀请 {count} 位成员，接听来电即可入会。"
                        )
                    }
                }
            }
        };
        self.push_message(actor, goal.as_deref(), "user", request, client);
        self.push_message(actor, goal.as_deref(), "bot", &reply, client);
        Ok(true)
    }
}

#[cfg(test)]
mod tests;
