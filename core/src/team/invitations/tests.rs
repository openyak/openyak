use super::*;

fn project() -> Team {
    let mut t = Team::default();
    t.bootstrap("workspace", &["codex".into()]).unwrap();
    t.bots[0].name = "Maya".into();
    t.bots[1].name = "Alex".into();
    for (name, role) in [
        ("林澈", "图形工程师"),
        ("周航", "开发"),
        ("陈屿", "开发"),
        ("许宁", "QA"),
    ] {
        t.bots.push(Bot {
            id: new_id(),
            name: name.into(),
            role: role.into(),
            engine: "codex".into(),
            ..Default::default()
        })
    }
    t
}
fn chat(t: &mut Team, text: &str) -> bool {
    let p = json!({"client_id":new_id(),"bot_id":t.bots[1].id,"text":text});
    t.invite_from_chat(&p, &["codex".into()]).unwrap()
}

#[test]
fn a_private_request_calls_everyone_even_when_the_lead_is_busy() {
    let mut t = project();
    let lead = t.bots[0].id.clone();
    t.send(
        &json!({"client_id":new_id(),"bot_id":lead,"text":"work"}),
        true,
    )
    .unwrap();
    t.claim(&["codex".into()], &Default::default()).unwrap();
    let p = json!({"client_id":"book","bot_id":t.bots[1].id,"text":"把Team里面所有的line都毁掉拉一个会 I mean, 来一个meeting"});
    assert!(t.invite_from_chat(&p, &["codex".into()]).unwrap());
    assert!(!t.invite_from_chat(&p, &["codex".into()]).unwrap());
    t.send(&p, false).unwrap();
    assert_eq!(t.calls.len(), 1);
    let c = &t.calls[0];
    assert_eq!(c.organizer_id.as_deref(), Some(t.bots[1].id.as_str()));
    assert_eq!(c.invitation_id.as_deref(), Some("book"));
    assert_eq!(c.status, "ringing");
    assert_eq!(c.members.len(), 6);
    assert!(c.lines.is_empty() && t.proposals.is_empty());
    assert!(t
        .messages
        .iter()
        .all(|m| m.client_id != "book" || m.bot_id == t.bots[1].id));
    assert_eq!(t.attempts.len(), 1);
    assert_eq!(t.attempts[0].status, "running");
    assert_eq!(t.events.last().unwrap().kind, "call");
    let id = c.id.clone();
    t.call(&json!({"op":"answer","call_id":id}), &["codex".into()])
        .unwrap();
    assert_eq!(t.calls[0].status, "live");
}

#[test]
fn tomorrow_at_local_time_with_specific_invitees() {
    for s in [
        "明天上午九点半请叫上 Maya 和 QA 开会",
        "Schedule a meeting with Maya and QA tomorrow at 9:30am",
    ] {
        let mut t = project();
        assert!(chat(&mut t, s));
        let c = t
            .calls
            .first()
            .unwrap_or_else(|| panic!("missing invitation {s}"));
        assert_eq!(c.members.len(), 2);
        assert!(c.members.iter().any(|m| m.bot_id == t.bots[0].id));
        assert!(c.members.iter().any(|m| m.bot_id == t.bots[5].id));
        assert_eq!(c.status, "scheduled");
        let expected = Local::now()
            .date_naive()
            .succ_opt()
            .unwrap()
            .and_hms_opt(9, 30, 0)
            .unwrap();
        assert_eq!(c.at.with_timezone(&Local).naive_local(), expected);
        let at = c.at;
        assert!(t.ring_calls(at).unwrap());
        assert_eq!(t.calls[0].status, "ringing");
    }
}

#[test]
fn ambiguous_commands_wait_for_the_owner_in_the_same_chat() {
    let mut t = project();
    assert!(chat(&mut t, "请拉一个会"));
    assert!(t.calls.is_empty());
    assert!(chat(&mut t, "全员"));
    assert_eq!(t.calls.len(), 1);
    let mut t = project();
    assert!(chat(&mut t, "明天帮我安排一个全员会议"));
    assert!(t.calls.is_empty());
    assert!(chat(&mut t, "上午10点"));
    assert_eq!(t.calls[0].status, "scheduled");
    let mut t = project();
    assert!(chat(&mut t, "拉开发开会"));
    assert!(t.calls.is_empty());
    assert!(t.attempts.is_empty());
}

#[test]
fn relative_times_recurrence_and_unambiguous_dates() {
    let now = Local
        .with_ymd_and_hms(2026, 1, 6, 10, 0, 0)
        .single()
        .unwrap()
        .to_utc();
    assert_eq!(
        timing("五分钟后开会", now),
        When::At(now + Duration::minutes(5), "once")
    );
    assert_eq!(
        timing("book a team meeting in 2 hours", now),
        When::At(now + Duration::hours(2), "once")
    );
    assert_eq!(
        timing("schedule an all-hands meeting tomorrow at 3pm", now),
        When::At(now + Duration::hours(29), "once")
    );
    assert_eq!(
        timing("请每天上午九点开会", now),
        When::At(now + Duration::hours(23), "daily")
    );
    assert_eq!(
        timing("每周三下午三点开会", now),
        When::At(now + Duration::hours(29), "weekly")
    );
    assert_eq!(
        timing("2026-01-08 15:00 开会", now),
        When::At(now + Duration::hours(53), "once")
    );
    assert_eq!(timing("今天早上9点开会", now), When::Unclear);
    assert_eq!(timing("明天上午开会", now), When::Unclear);
    assert_eq!(timing("明天下午3点或5点", now), When::Unclear);
    assert_eq!(timing("今天16:61开会", now), When::Unclear);
}

#[test]
fn no_invite_from_quoted_negative_non_owner_or_uncertain_messages() {
    let mut t = project();
    for s in [
        "不要召集全员会议",
        "请帮我写一份全员会议邀请函",
        "how do I schedule an all-hands meeting?",
        "don't call a team meeting",
        "帮我整理会议记录",
        "把全员会议安排发给我",
        "帮我转告 PM 明天开会",
        "帮我拉 Maya 和 Jordan 开会",
        "如果大家愿意就开个会",
    ] {
        chat(&mut t, s);
        assert!(t.calls.is_empty(), "{s}");
    }
    for p in [
        json!({"bot_id":t.bots[1].id,"client_id":"external:1"}),
        json!({"bot_id":t.bots[1].id,"client_id":"input","source":"external"}),
        json!({"bot_id":t.bots[0].id,"client_id":"1"}),
        json!({"bot_id":t.bots[1].id,"client_id":"2","hold_for_attempt_id":"pending"}),
    ] {
        let mut p = p;
        p["text"] = json!("请现在召集全员会议");
        assert!(!t.invite_from_chat(&p, &["codex".into()]).unwrap());
    }
    t.send(
        &json!({"client_id":"local","bot_id":t.bots[1].id,"text":"请现在召集全员会议"}),
        false,
    )
    .unwrap();
    assert!(t.calls.is_empty());
}

#[test]
fn active_private_turn_and_retries_do_not_block_or_duplicate_an_invitation() {
    let mut t = project();
    t.send(
        &json!({"client_id":"chat","text":"how are we doing?", "bot_id":t.bots[1].id}),
        false,
    )
    .unwrap();
    let active = t
        .claim(&["codex".into()], &Default::default())
        .unwrap()
        .0
        .unwrap();
    let p = json!({"client_id":"meeting","bot_id":active.bot_id,"steer_attempt_id":active.id,"text":"Invite everyone to a meeting in 10 minutes about Project Alpha"});
    assert!(t.invite_from_chat(&p, &["codex".into()]).unwrap());
    assert!(t.invite_from_chat(&p, &["codex".into()]).unwrap());
    assert_eq!(t.calls[0].topic, "Project Alpha");
    assert_eq!(t.calls[0].status, "scheduled");
    assert_eq!(t.calls[0].members.len(), 6);
    assert_eq!(t.attempts.len(), 1);
    assert_eq!(t.attempts[0].status, "running");
    assert_eq!(t.calls.len(), 1);
}

#[test]
fn follow_up_is_scoped_and_keeps_the_draft_until_both_fields_are_clear() {
    let mut t = project();
    assert!(chat(&mut t, "Schedule a meeting"));
    assert!(chat(&mut t, "tomorrow at 3pm"));
    assert!(t.calls.is_empty());
    assert!(chat(&mut t, "everyone"));
    assert_eq!(t.calls[0].members.len(), 6);
    assert_eq!(
        t.calls[0]
            .at
            .with_timezone(&Local)
            .format("%H:%M")
            .to_string(),
        "15:00"
    );
    let mut t = project();
    assert!(chat(&mut t, "帮我约个会"));
    assert!(!chat(&mut t, "Maya 最近的进度呢？"));
    assert!(!chat(&mut t, "全员"));
    assert!(t.calls.is_empty());
    assert!(chat(&mut t, "预约一个全员会议"));
    assert!(chat(&mut t, "现在"));
    assert_eq!(t.calls[0].status, "ringing");
}
