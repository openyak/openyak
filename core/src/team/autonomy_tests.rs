use super::*;

fn team() -> Team {
    let mut team = Team {
        project_id: new_id(),
        managed: true,
        ..Default::default()
    };
    team.bootstrap("周末指南", &["codex".into()]).unwrap();
    for (name, role) in [("周航", "开发"), ("沈宁", "独立验收")] {
        team.org(
            "bot.create",
            &json!({"bot":{"name":name, "role":role, "brief":"按职责协助负责人",
                "manager_id":team.bots[0].id, "engine":"codex"}}),
            &["codex".into()],
        )
        .unwrap();
    }
    team
}

fn next(team: &mut Team) -> Attempt {
    let turn = team
        .claim(&["codex".into()], &Default::default())
        .unwrap()
        .0
        .unwrap();
    team.attempts
        .iter_mut()
        .find(|a| a.id == turn.id)
        .unwrap()
        .stop("done", "");
    turn
}

fn ask(team: &mut Team, bot: usize, question: &str) -> Attempt {
    team.send(
        &json!({"bot_id":team.bots[bot].id,"text":question,"client_id":new_id()}),
        false,
    )
    .unwrap();
    next(team)
}

fn data(team: &Team, turn: &Attempt) -> Value {
    serde_json::from_str(
        team.prompt(turn, "周末指南")
            .unwrap()
            .lines()
            .last()
            .unwrap(),
    )
    .unwrap()
}

fn propose(team: &mut Team, turn: &Attempt, fields: Value) -> Result<Value> {
    let mut draft =
        json!({"action":"goal","text":"先做可用版本","title":"周末指南","objective":"制作单页"});
    draft
        .as_object_mut()
        .unwrap()
        .extend(fields.as_object().unwrap().clone());
    team.propose(turn, serde_json::from_value(draft)?)?;
    Ok(serde_json::to_value(team.proposals.last().unwrap())?)
}

fn approve(team: &mut Team, plan: &Value) -> Result<()> {
    team.resolve_proposal(
        &json!({"proposal_id":plan["id"], "approve":true}),
        &["codex".into()],
    )
}

fn act(team: &mut Team, turn: &Attempt, action: Value) -> Result<()> {
    let mut copy = team.clone();
    copy.apply(turn, &serde_json::from_value(action)?)?;
    *team = copy;
    Ok(())
}

#[test]
fn lead_recovers_a_bad_batch_and_independent_qa_completes_the_delivery() {
    let mut t = team();
    let dev = t.bots[2].id.clone();
    let qa = t.bots[3].id.clone();
    let turn = ask(&mut t, 0, "交付网页，安排独立验收");
    let roster = &data(&t, &turn)["roster"];
    assert_eq!(roster[0]["may_edit_local_copy"], true);
    assert_eq!(roster[2]["may_edit_local_copy"], false);
    assert_eq!(roster[3]["can_review_goal"], true);
    let plan = propose(&mut t, &turn, json!({})).unwrap();
    assert_eq!(plan["reviewer_id"], qa);
    assert!(t.goals.is_empty());
    approve(&mut t, &plan).unwrap();
    assert_eq!(t.goals[0].reviewer_id.as_ref(), Some(&qa));
    let lead = next(&mut t);
    let prompt = data(&t, &lead);
    assert_eq!(prompt["reviewer"], "沈宁");
    let reviewer = prompt["roster"]
        .as_array()
        .unwrap()
        .iter()
        .find(|b| b["id"] == qa)
        .unwrap();
    assert_eq!(reviewer["review_only"], true);
    assert_eq!(reviewer["can_assign"], false);
    for action in ["ask", "delegate"] {
        let err = act(
            &mut t,
            &lead,
            json!({"action":action, "target_id":qa, "text":"协助制作"}),
        )
        .unwrap_err();
        assert!(err
            .to_string()
            .contains(tr("independent reviewer", "独立复核人")));
    }
    let batch = json!({"action":"delegate","text":"实现并检查","assignments":[
        {"target_id":dev,"text":"制作网页","requires_write":true},
        {"target_id":dev,"text":"检查","after":[0],"requires_write":false}
    ]});
    act(&mut t, &lead, batch.clone()).unwrap();
    assert_eq!(t.work.len(), 1);
    let retry = next(&mut t);
    assert_eq!(retry.bot_id, lead.bot_id);
    assert!(retry.write && retry.instruction.contains(tr("Save the files", "保存")));
    assert!(act(&mut t, &retry, batch).is_err());
    act(
        &mut t,
        &retry,
        json!({"action":"delegate","target_id":dev,"text":"检查保存的网页","requires_write":false}),
    )
    .unwrap();
    let check = next(&mut t);
    assert!(!check.write && check.bot_id == dev);
    act(
        &mut t,
        &check,
        json!({"action":"submit","text":"筛选正确","evidence":["原脚本测试"]}),
    )
    .unwrap();
    let submit = next(&mut t);
    assert_eq!(
        data(&t, &submit)["accepted_results"][0]["result"],
        "筛选正确"
    );
    act(
        &mut t,
        &submit,
        json!({"action":"deliver","text":"已完成筛选","evidence":["index.html"]}),
    )
    .unwrap();
    assert_ne!(t.goals[0].status, "delivered");
    let review = next(&mut t);
    assert_eq!(review.bot_id, qa);
    assert_eq!(review.kind, "review");
    assert!(!review.write);
    let note = "模拟筛选 3 项全通过，未测真机";
    act(
        &mut t,
        &review,
        json!({"action":"review","approved":true,"text":note}),
    )
    .unwrap();
    assert_eq!(t.goals[0].status, "delivered");
    assert_eq!(t.goals[0].result, "已完成筛选");
    assert_eq!(t.work[0].review_note, note);
    assert!(t
        .messages
        .iter()
        .any(|m| m.bot_id == lead.bot_id && m.text.contains(note)));
    let summary = ask(&mut t, 1, "实际验证了哪些？");
    let response = data(&t, &summary);
    let facts = &response["goals"][0]["delivery"];
    assert_eq!(facts["result"], "已完成筛选");
    assert_eq!(facts["checks"][0]["review"], note);
    assert_eq!(facts["checks"][0]["reviewed_by"], "沈宁");
    assert_eq!(facts["checks"][0]["evidence"][0], "index.html");
    let mut external = summary;
    external.client_id = "external:other".into();
    assert!(data(&t, &external)["goals"].as_array().unwrap().is_empty());
}

#[test]
fn reviewer_authority_is_checked_at_proposal_and_at_confirmation() {
    let mut t = team();
    let turn = ask(&mut t, 0, "独立复核");
    for id in [t.bots[0].id.clone(), t.bots[1].id.clone(), new_id()] {
        assert!(propose(&mut t, &turn, json!({"reviewer_id":id})).is_err());
    }
    let qa = t.bots[3].id.clone();
    t.bots[3].paused = true;
    assert!(propose(&mut t, &turn, json!({})).is_err());
    t.bots[3].paused = false;
    t.bots[3].manager_id = Some(t.bots[2].id.clone());
    let plan = propose(&mut t, &turn, json!({"reviewer_id":qa})).unwrap();
    t.bots[3].manager_id = None;
    assert!(approve(&mut t, &plan).is_err());
    assert!(t.goals.is_empty());
    t.invalidate_proposals(Some(&qa));
    assert_eq!(t.proposals[0].status, "outdated");
}

#[test]
fn published_text_can_be_revised_only_by_explicit_selection() -> Result<()> {
    use std::fs;
    let root = std::env::temp_dir().join(new_id());
    let source = root.join("managed").join(new_id());
    fs::create_dir_all(&source)?;
    let source = source.to_str().unwrap();
    let mut t = team();
    let initial = ask(&mut t, 0, "要搬家了，帮我列个清单");
    let plan = propose(
        &mut t,
        &initial,
        json!({"title":"搬家清单","objective":"列出要做的事"}),
    )?;
    approve(&mut t, &plan)?;
    let author = next(&mut t);
    t.goals[0].workspace =
        workspace::prepare(&root, &t.project_id, source, Some(&t.goals[0]), None, "v1")?;
    let text = "- [ ] 联系搬家公司\n- [ ] 打包衣服";
    let delivery = json!({"action":"deliver","text":text,"evidence":["逐项核对"]});
    let manifest = delivery::capture(&root, &t, &author, &delivery)?.unwrap();
    act(&mut t, &author, delivery)?;
    delivery::record(&mut t, &author, manifest)?;
    let original = t.goals[0].clone();
    assert!(t.text_delivery(&original));
    assert!(t.default_base().is_none());
    assert!(original.artifacts.is_empty());

    let mut edit = ask(&mut t, 0, "再加上水电的事");
    edit.goal_id = Some(original.id.clone());
    assert_eq!(data(&t, &edit)["goals"][0]["can_continue"], true);
    let revision = propose(&mut t, &edit, json!({"objective":"补充水电安排"}))?;
    assert_eq!(revision["base_goal_id"], original.id);
    assert_eq!(t.goals.len(), 1);
    approve(&mut t, &revision)?;
    let owner = next(&mut t);
    let copy = workspace::prepare(
        &root,
        &t.project_id,
        source,
        Some(&t.goals[1]),
        Some(&original),
        "v2",
    )?;
    assert_ne!(copy, original.workspace);
    assert_eq!(fs::read_dir(copy)?.count(), 0);
    assert_eq!(data(&t, &owner)["base"]["published_text"], text);
    assert!(data(&t, &owner)["base"]["artifacts"].is_null());
    assert_eq!(t.goals[0].result, text);
    assert_eq!(t.goals[0].status, "delivered");

    let mut other = owner.clone();
    other.bot_id = t.bots[2].id.clone();
    assert!(data(&t, &other)["base"]["published_text"].is_null());
    t.goals[0].result = "迁".repeat(9000);
    assert_eq!(
        data(&t, &owner)["base"]["published_text"]
            .as_str()
            .unwrap()
            .chars()
            .count(),
        8000
    );
    for invalid in [
        Goal {
            client_id: "external:test".into(),
            ..original.clone()
        },
        Goal {
            client_id: "schedule:test".into(),
            ..original.clone()
        },
        Goal {
            source_revision: t.source_revision + 1,
            ..original.clone()
        },
        Goal {
            result: " ".into(),
            ..original.clone()
        },
        Goal {
            delivery_hash: "a".repeat(64),
            ..original.clone()
        },
    ] {
        t.goals[0] = invalid;
        assert!(t.delivery_base(&original.id).is_err());
        assert!(data(&t, &owner)["base"]["published_text"].is_null());
    }
    t.goals[0] = original;
    t.goals[0].read_only = true;
    assert!(!t.text_delivery(&t.goals[0]));
    fs::remove_dir_all(root)?;
    Ok(())
}

#[test]
fn iterations_pin_the_original_files_reviewer_and_read_only_scope() {
    let mut t = team();
    let qa = t.bots[3].id.clone();
    let dev = t.bots[2].id.clone();
    let original = Goal {
        id: new_id(),
        owner_id: t.bots[0].id.clone(),
        status: "delivered".into(),
        source_revision: t.source_revision,
        reviewer_id: Some(qa.clone()),
        workspace: "v1".into(),
        artifacts: vec!["index.html".into()],
        artifact_hashes: [("index.html".into(), "a".repeat(64))].into(),
        ..Default::default()
    };
    t.goals.push(original.clone());
    let turn = ask(&mut t, 0, "只读检查");
    assert!(propose(&mut t, &turn, json!({"base_goal_id":"unknown"})).is_err());
    let plan = propose(
        &mut t,
        &turn,
        json!({"read_only":true,"objective":"检查筛选"}),
    )
    .unwrap();
    assert_eq!(plan["base_goal_id"], original.id);
    assert!(plan["reviewer_id"].is_null());
    approve(&mut t, &plan).unwrap();
    let inspect = next(&mut t);
    assert!(!inspect.write);
    assert_eq!(data(&t, &inspect)["base"]["artifacts"][0], "index.html");
    assert_eq!(
        data(&t, &inspect)["base"]["sha256"]["index.html"],
        "a".repeat(64)
    );
    assert!(act(
        &mut t,
        &inspect,
        json!({"action":"delegate","target_id":dev,"text":"编辑","requires_write":true})
    )
    .is_err());
    act(
        &mut t,
        &inspect,
        json!({"action":"deliver","text":"已检查","evidence":["筛选可用"]}),
    )
    .unwrap();
    t.goals[1].workspace = "inspection".into();
    let mut turn = ask(&mut t, 0, "加个重置按钮");
    turn.goal_id = Some(t.goals[1].id.clone());
    let followup = propose(&mut t, &turn, json!({})).unwrap();
    assert_eq!(followup["base_goal_id"], original.id);
    assert_eq!(followup["reviewer_id"], qa);
    t.goals.push(Goal {
        id: new_id(),
        updated_at: now(),
        ..original.clone()
    });
    approve(&mut t, &followup).unwrap();
    assert_eq!(
        t.goals.last().unwrap().base_goal_id.as_ref(),
        Some(&original.id)
    );
    let fresh = propose(&mut t, &turn, json!({"base_goal_id":"source"})).unwrap();
    approve(&mut t, &fresh).unwrap();
    assert!(t.goals.last().unwrap().base_goal_id.is_none());
    turn.instruction = "仅改配色，无需独立验收".into();
    let quick = propose(&mut t, &turn, json!({})).unwrap();
    assert_eq!(quick["base_goal_id"], original.id);
    assert!(quick["reviewer_id"].is_null());
    // An explicitly selected delivery must not silently switch to a
    // different one when its source has just become unavailable.
    t.goals[1].workspace.clear();
    assert!(propose(&mut t, &turn, json!({})).is_err());
}

#[test]
fn secretary_can_find_an_older_result_and_sees_limits_but_no_private_error() {
    let mut t = team();
    for i in 0..20 {
        t.goals.push(Goal {
            id: new_id(),
            title: format!("周末指南第{i}版"),
            updated_at: format!("2026-01-{:02}", i + 1),
            status: "delivered".into(),
            result: format!("开头{}未测真机", "测".repeat(5000)),
            ..Default::default()
        });
    }
    t.goals.push(Goal {
        id: new_id(),
        title: "中断".into(),
        updated_at: "2026-02-01".into(),
        status: "failed".into(),
        summary: "只读：private-runtime-path".into(),
        ..Default::default()
    });
    let question = ask(&mut t, 1, "周末指南第0版的未测项和当前风险");
    let response = data(&t, &question);
    let goals = response["goals"].as_array().unwrap();
    assert_eq!(goals[0]["title"], "周末指南第0版");
    let result = goals[0]["delivery"]["result"].as_str().unwrap();
    assert!(result.starts_with("开头") && result.ends_with("未测真机"));
    assert_eq!(result.chars().count(), 3200);
    assert_eq!(goals.iter().filter(|g| !g["delivery"].is_null()).count(), 3);
    assert!(goals[1]["summary"]
        .as_str()
        .unwrap()
        .contains(tr("take over", "负责人接手")));
    assert!(!response.to_string().contains("private-runtime-path"));
}

#[test]
fn queued_write_assignment_cannot_outlive_member_write_access() {
    let mut t = team();
    let dev = t.bots[2].id.clone();
    t.bots[2].write = true;
    let turn = ask(&mut t, 0, "制作网页");
    let plan = propose(&mut t, &turn, json!({})).unwrap();
    approve(&mut t, &plan).unwrap();
    let lead = next(&mut t);
    act(
        &mut t,
        &lead,
        json!({"action":"delegate","target_id":dev,"text":"增加按钮","requires_write":true}),
    )
    .unwrap();
    assert!(t.work[1].requires_write);
    t.bots[2].write = false;
    assert!(t
        .claim(&["codex".into()], &Default::default())
        .unwrap()
        .0
        .is_none());
    assert_eq!(t.goals[0].status, "paused");
}
