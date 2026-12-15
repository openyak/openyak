use super::*;

fn setup() -> Team {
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
fn assign(t: &mut Team, bot: usize, priority: u8) -> String {
    t.send(
        &json!({"bot_id":t.bots[bot].id,"text":"prepare","client_id":new_id(),"priority":priority}),
        true,
    )
    .unwrap();
    t.goals.last().unwrap().id.clone()
}
fn claim(t: &mut Team) -> Attempt {
    t.claim(&["codex".into()], &Default::default())
        .unwrap()
        .0
        .unwrap()
}
fn act(t: &mut Team, a: &Attempt, input: Value) -> Result<()> {
    let mut next = t.clone();
    let bound = next.active_task(a.task_id.as_deref().unwrap())?.clone();
    next.attempts
        .iter_mut()
        .find(|x| x.id == a.id)
        .unwrap()
        .stop("done", "");
    next.apply(&bound, &serde_json::from_value(input)?)?;
    *t = next;
    Ok(())
}

#[test]
fn org_is_project_scoped_and_copy_is_unprivileged() {
    let mut t = setup();
    let mut other = Team {
        project_id: new_id(),
        ..Default::default()
    };
    t.bots[1].memory = "private".into();
    other
        .template(&json!({}), Some(t.clone()), &["codex".into()])
        .unwrap();
    assert_eq!(other.bots[1].manager_id.as_ref(), Some(&other.bots[0].id));
    assert!(other
        .bots
        .iter()
        .all(|b| !b.write && b.memory.is_empty() && b.delegates.is_empty()));
    assert!(!other.can_assign(&other.bots[0].id, &t.bots[1].id));
    assert!(other
        .org("bot.archive", &json!({"bot_id":other.bots[0].id}), &[])
        .is_err());
    t.bots[0].manager_id = Some(t.bots[2].id.clone());
    assert!(t.validate_org().is_err());
    other.bots[1].manager_id = Some(t.bots[0].id.clone());
    assert!(other.validate_org().is_err());
}

#[test]
fn priority_parallelism_and_attempt_fencing() {
    let mut t = setup();
    let low = assign(&mut t, 0, 0);
    let high = assign(&mut t, 1, 3);
    let third = assign(&mut t, 1, 1);
    let a = claim(&mut t);
    let b = claim(&mut t);
    assert_eq!(a.goal_id.as_ref(), Some(&high));
    assert_eq!(b.goal_id.as_ref(), Some(&low));
    assert_ne!(a.task_id, b.task_id);
    assert!(t
        .claim(&["codex".into()], &Default::default())
        .unwrap()
        .0
        .is_none());
    t.control(
        "goal.update",
        &json!({"goal_id":high,"text":"replace scope"}),
    )
    .unwrap();
    assert!(act(
        &mut t,
        &a,
        json!({"action":"deliver","text":"stale","evidence":["a"]})
    )
    .is_err());
    assert!(t.active_task(b.task_id.as_ref().unwrap()).is_ok());
    let fresh = claim(&mut t);
    assert_eq!(fresh.goal_id.as_ref(), Some(&high));
    t.control("goal.cancel", &json!({"goal_id":high})).unwrap();
    assert!(t.active_task(fresh.task_id.as_ref().unwrap()).is_err());
    assert_eq!(claim(&mut t).goal_id, Some(third));
}

#[test]
fn batch_checks_authority_and_dependencies_and_wakes_parent_once() {
    let mut t = setup();
    let g = assign(&mut t, 1, 1);
    let pm = claim(&mut t);
    let ids: Vec<_> = t.bots.iter().map(|b| b.id.clone()).collect();
    assert!(act(
        &mut t,
        &pm,
        json!({"action":"delegate","text":"x","target_id":ids[0]})
    )
    .is_err());
    assert!(act(
        &mut t,
        &pm,
        json!({"action":"delegate","text":"x","target_id":ids[2],"reviewer_id":ids[2]})
    )
    .is_err());
    assert!(act(&mut t,&pm,json!({"action":"delegate","text":"x","assignments":[{"target_id":ids[3],"text":"bad","after":[0]}]})).is_err());
    act(
        &mut t,
        &pm,
        json!({"action":"delegate","text":"split","assignments":[
        {"target_id":ids[2],"text":"one"},{"target_id":ids[3],"text":"two","after":[0]}]}),
    )
    .unwrap();
    let dev = claim(&mut t);
    assert!(t
        .claim(&["codex".into()], &Default::default())
        .unwrap()
        .0
        .is_none());
    assert!(act(
        &mut t,
        &dev,
        json!({"action":"submit","text":"no evidence"})
    )
    .is_err());
    act(
        &mut t,
        &dev,
        json!({"action":"submit","text":"built","evidence":["item"]}),
    )
    .unwrap();
    assert!(act(
        &mut t,
        &dev,
        json!({"action":"submit","text":"twice","evidence":["item"]})
    )
    .is_err());
    let check = claim(&mut t);
    assert!(t
        .prompt(&check, "sample-project")
        .unwrap()
        .contains("built"));
    act(
        &mut t,
        &check,
        json!({"action":"submit","text":"passed","evidence":["proof"]}),
    )
    .unwrap();
    let parent = claim(&mut t);
    assert_eq!(parent.bot_id, ids[1]);
    act(
        &mut t,
        &parent,
        json!({"action":"deliver","text":"accepted","evidence":["proof"]}),
    )
    .unwrap();
    assert_eq!(t.goal(&g).unwrap().status, "delivered");
    assert_eq!(t.messages.len(), 2);
    assert!(t.attempts.iter().all(|a| !a.live()));
}

#[test]
fn reviewer_decision_version_rework_and_limits() {
    let mut t = setup();
    t.send(
        &json!({"bot_id":t.bots[2].id,"text":"write","client_id":"a","reviewer_id":t.bots[3].id}),
        true,
    )
    .unwrap();
    let work = claim(&mut t);
    act(
        &mut t,
        &work,
        json!({"action":"deliver","text":"v1","evidence":["candidate"]}),
    )
    .unwrap();
    let reviewer = claim(&mut t);
    assert!(!reviewer.write);
    act(
        &mut t,
        &reviewer,
        json!({"action":"escalate","text":"which standard?"}),
    )
    .unwrap();
    let answer = json!({"decision_id":t.decisions[0].id,"answer":"strict"});
    t.resolve(&answer).unwrap();
    assert!(t.resolve(&answer).is_err());
    let review2 = claim(&mut t);
    assert!(t
        .prompt(&review2, "sample-project")
        .unwrap()
        .contains("strict"));
    act(
        &mut t,
        &review2,
        json!({"action":"review","text":"bad","approved":false}),
    )
    .unwrap();
    assert_eq!(t.work[0].version, 2);
    assert!(t.work[0].evidence.is_empty());
    t.settings.max_turns = 3;
    assert!(t
        .claim(&["codex".into()], &Default::default())
        .unwrap()
        .0
        .is_none());
    assert_eq!(t.goals[0].status, "paused");
    t.settings.max_turns = 6;
    t.control("goal.resume", &json!({"goal_id":t.goals[0].id}))
        .unwrap();
    let redo = claim(&mut t);
    assert!(redo.write);
    act(
        &mut t,
        &redo,
        json!({"action":"deliver","text":"v2","evidence":["candidate2"]}),
    )
    .unwrap();
    let last = claim(&mut t);
    act(
        &mut t,
        &last,
        json!({"action":"review","text":"ok","approved":true}),
    )
    .unwrap();
    assert_eq!(t.goals[0].result, "v2");
}

#[test]
fn dialog_history_and_external_privacy() {
    let mut t = setup();
    t.bots[0].memory = "private-notes".into();
    t.settings.memory = "shared-notes".into();
    let actor = t.bots[0].id.clone();
    let peer = t.bots[1].id.clone();
    t.push_message(&actor, None, "user", "private-dialog", "past");
    t.push_message(&peer, None, "user", "peer-dialog", "other");
    let p = json!({"client_id":"id","bot_id":actor,"text":"status"});
    t.send(&p, false).unwrap();
    t.send(&p, false).unwrap();
    assert!(t.send(&p, true).is_err());
    let a = claim(&mut t);
    let prompt = t.prompt(&a, "sample-project").unwrap();
    assert!(
        prompt.contains("private-dialog")
            && prompt.contains("private-notes")
            && !prompt.contains("peer-dialog")
    );
    assert!(!a.write);
    assert!(act(&mut t, &a, json!({"action":"deliver","text":"bad"})).is_err());
    let mut ext = a;
    ext.client_id = "external:test".into();
    let public = t.prompt(&ext, "sample-project").unwrap();
    assert!(!public.contains("private") && !public.contains("shared-notes"));
}

#[test]
fn schedules_coalesce_missed_ticks_and_do_not_overlap() {
    let mut t = setup();
    for kind in ["digest", "goal"] {
        t.schedule(
            "schedule.create",
            &json!({"kind":kind,"text":"weekly","bot_id":t.bots[0].id,
            "next_at":"2020-01-01T00:00:00Z","every_minutes":10}),
        )
        .unwrap();
    }
    assert!(t.scheduled().unwrap());
    assert_eq!(t.goals.len(), 1);
    assert!(!t.scheduled().unwrap());
    t.schedules[1].next_at = "2024-01-01T00:00:00Z".into();
    t.scheduled().unwrap();
    assert_eq!(t.goals.len(), 1);
    assert_eq!(t.messages.len(), 2);
    assert_eq!(t.messages[0].role, "bot");
}

#[test]
fn backup_and_project_cleanup_preserve_legacy_data() {
    let dir = std::env::temp_dir().join(new_id());
    std::fs::create_dir(&dir).unwrap();
    let path = dir.join("openyak.db");
    let p;
    {
        let store = Store::open(&path).unwrap();
        p = store.create_project("old", "/tmp").unwrap();
        let task = store.create_task(Some(&p.id), "legacy").unwrap();
        store
            .insert_message(&task.id, "user", None, &[], "done")
            .unwrap();
        store
            .conn
            .lock()
            .unwrap()
            .execute_batch("DROP TABLE team_tasks; DROP TABLE team_state;")
            .unwrap();
    }
    let store = Store::open(&path).unwrap();
    assert!(path.with_extension("before-teams.db").exists());
    let mut t = setup();
    t.project_id = p.id.clone();
    persist(&store.conn.lock().unwrap(), &mut t).unwrap();
    assert_eq!(store.list_tasks(Some(&p.id)).unwrap().len(), 1);
    let goal = assign(&mut t, 0, 1);
    persist(&store.conn.lock().unwrap(), &mut t).unwrap();
    assert!(store.update_project(&p.id, "new", "/moved").is_err());
    assert!(store.delete_project(&p.id).is_err());
    assert_eq!(store.get_project(&p.id).unwrap().unwrap().path, "/tmp");
    t.control("goal.cancel", &json!({"goal_id":goal})).unwrap();
    persist(&store.conn.lock().unwrap(), &mut t).unwrap();
    store.delete_project(&p.id).unwrap();
    assert!(load(&store.conn.lock().unwrap(), &p.id).is_err());
    drop(store);
    std::fs::remove_dir_all(dir).unwrap();
}

#[test]
fn disable_preserves_queue_and_resume_waits_for_cancelled_worker() {
    let mut t = setup();
    let one = assign(&mut t, 2, 2);
    let two = assign(&mut t, 2, 1);
    let a = claim(&mut t);
    t.configure(&json!({"settings":{"enabled":false}})).unwrap();
    assert_eq!(t.attempts[1].status, "queued");
    assert!(t.goals.iter().all(|g| g.status == "paused"));
    assert!(t.active_task(a.task_id.as_ref().unwrap()).is_err());
    t.configure(&json!({"settings":{"enabled":true}})).unwrap();
    for id in [&one, &two] {
        t.control("goal.resume", &json!({"goal_id":id})).unwrap();
    }
    let workers = [a.task_id.unwrap()].into_iter().collect();
    assert!(t.claim(&["codex".into()], &workers).unwrap().0.is_none());
    let b = claim(&mut t);
    assert_eq!(b.goal_id, Some(one));
    act(
        &mut t,
        &b,
        json!({"action":"deliver","text":"ok","evidence":["ok"]}),
    )
    .unwrap();
    assert_eq!(claim(&mut t).goal_id, Some(two));
}

#[test]
fn independent_non_git_copies_exclude_app_data_and_links() {
    use std::fs;
    let root = std::env::temp_dir().join(new_id());
    let src = root.join("managed").join("writing");
    fs::create_dir_all(&src).unwrap();
    for name in [
        "draft.md",
        ".env",
        "credentials.json",
        "bot-access-test.json",
        "openyak.db",
    ] {
        fs::write(src.join(name), "original").unwrap();
    }
    #[cfg(unix)]
    std::os::unix::fs::symlink(src.join("draft.md"), src.join("reference")).unwrap();
    let mut t = setup();
    assign(&mut t, 0, 1);
    assign(&mut t, 1, 1);
    let prepare = |i: usize, source: &Path| {
        workspace::prepare(
            &root,
            &t.project_id,
            source.to_str().unwrap(),
            Some(&t.goals[i]),
            None,
            "test",
        )
    };
    let first = PathBuf::from(prepare(0, &src).unwrap());
    assert_eq!(fs::read_dir(&first).unwrap().count(), 1);
    fs::write(first.join("draft.md"), "edited").unwrap();
    assert!(prepare(1, &first).is_err());
    let second = PathBuf::from(prepare(1, &src).unwrap());
    for dir in [&src, &second] {
        assert_eq!(
            fs::read_to_string(dir.join("draft.md")).unwrap(),
            "original"
        );
    }
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn final_reviewer_cannot_be_assigned_nested_execution() {
    let mut t = setup();
    let ids: Vec<_> = t.bots.iter().map(|b| b.id.clone()).collect();
    t.send(
        &json!({"bot_id":ids[0],"reviewer_id":ids[3],"text":"write","client_id":"a"}),
        true,
    )
    .unwrap();
    let cto = claim(&mut t);
    act(
        &mut t,
        &cto,
        json!({"action":"delegate","text":"plan","target_id":ids[1]}),
    )
    .unwrap();
    let pm = claim(&mut t);
    assert!(act(
        &mut t,
        &pm,
        json!({"action":"delegate","text":"do","target_id":ids[3]})
    )
    .is_err());
    act(
        &mut t,
        &pm,
        json!({"action":"delegate","text":"do","target_id":ids[2],"reviewer_id":ids[3]}),
    )
    .unwrap();
}

fn start_dialog(t: &mut Team, index: usize) -> Attempt {
    let question =
        json!({"bot_id":t.bots[index].id, "client_id":new_id(), "text":"给我一份改进方案"});
    t.send(&question, false).unwrap();
    claim(t)
}

#[test]
fn draft_can_build_a_branch_and_move_existing_reports_only_after_confirmation() {
    let mut t = setup();
    let a = start_dialog(&mut t, 0);
    let actor = a.bot_id.clone();
    let qa = t.bots[3].id.clone();
    let changes = json!({"action":"team","text":"建立体验组","changes":[
        {"op":"create","name":"云帆","role":"体验负责人","brief":"推进体验改进","manager_id":actor},
        {"op":"create","name":"飞扬","role":"设计","brief":"负责交互设计","manager_id":"new:0"},
        {"op":"update","bot_id":qa,"role":"体验 QA","manager_id":"new:0","brief":"验证可用性"}
    ]});
    t.propose(&a, serde_json::from_value(changes).unwrap())
        .unwrap();
    assert_eq!(t.bots.len(), 4);
    assert_eq!(t.bots[3].role, "QA");
    assert_eq!(t.proposals[0].id, t.messages.last().unwrap().id);
    assert_eq!(t.pending_count(), 1);
    let mut t: Team = serde_json::from_value(serde_json::to_value(t).unwrap()).unwrap();
    let resolution = json!({"proposal_id":t.proposals[0].id,"approve":true});
    t.resolve_proposal(&resolution, &["codex".into()]).unwrap();
    assert_eq!(t.bots.len(), 6);
    let leader = &t.bots[4];
    assert_eq!(leader.manager_id.as_ref(), Some(&actor));
    assert_eq!(t.bots[5].manager_id.as_ref(), Some(&leader.id));
    assert_eq!(t.bot(&qa).unwrap().manager_id.as_ref(), Some(&leader.id));
    assert_eq!(t.bot(&qa).unwrap().role, "体验 QA");
    assert!(t.bots[4..]
        .iter()
        .all(|b| !b.write && b.engine == "codex" && b.delegates.is_empty() && b.memory.is_empty()));
    assert!(t.goals.is_empty());
    assert_eq!(t.pending_count(), 0);
    assert!(t.resolve_proposal(&resolution, &["codex".into()]).is_err());
}

#[test]
fn proposal_cannot_escape_its_branch_grant_access_or_partially_apply() {
    let mut t = setup();
    t.bots[3].memory = "secret-qa-memory".into();
    let a = start_dialog(&mut t, 1);
    let prompt = t.prompt(&a, "demo").unwrap();
    assert!(prompt.contains("team_propose") && prompt.contains("demo"));
    assert!(!prompt.contains("secret-qa-memory"));
    let cto = t.bots[0].id.clone();
    let dev = t.bots[2].id.clone();
    let qa = t.bots[3].id.clone();
    let first = json!({"op":"update","bot_id":dev,"role":"前端开发"});
    for invalid in [
        json!({"op":"update","bot_id":cto,"role":"越权"}),
        json!({"op":"update","bot_id":qa,"manager_id":cto}),
        json!({"op":"update","bot_id":qa,"manager_id":"owner"}),
        json!({"op":"update","bot_id":qa,"manager_id":"new:0"}),
        json!({"op":"update","bot_id":qa,"manager_id":qa}),
        json!({"op":"update","bot_id":qa,"name":"陈栩"}),
        json!({"op":"update","bot_id":"another-project","name":"无效"}),
        json!({"op":"archive","bot_id":qa}),
    ] {
        let draft = json!({"action":"team","text":"调整","changes":[first,invalid]});
        assert!(t
            .propose(&a, serde_json::from_value(draft).unwrap())
            .is_err());
    }
    for key in [
        "write",
        "memory",
        "engine",
        "delegates",
        "paused",
        "archived",
        "model",
    ] {
        let mut change = first.clone();
        change[key] = json!(true);
        let draft = json!({"action":"team","text":"调整","changes":[change]});
        assert!(serde_json::from_value::<proposal::Draft>(draft).is_err());
    }
    assert_eq!(t.bot(&dev).unwrap().role, "开发");
    assert_eq!(t.bot(&dev).unwrap().revision, 1);
    assert!(t.proposals.is_empty());
    let draft = json!({"action":"team","text":"调整","changes":[first]});
    t.org(
        "bot.update",
        &json!({"bot_id":qa,"bot":{"role":"测试"}}),
        &[],
    )
    .unwrap();
    assert!(t
        .propose(&a, serde_json::from_value(draft).unwrap())
        .is_err());
}

#[test]
fn only_confirmed_goal_queues_work_and_only_once() {
    let mut t = setup();
    let a = start_dialog(&mut t, 0);
    let plan = json!({"action":"goal","title":"性能","text":"先测基线","objective":"核对冷启动速度并复测"});
    t.propose(&a, serde_json::from_value(plan).unwrap())
        .unwrap();
    assert_eq!(t.attempts.len(), 1);
    assert!(t.goals.is_empty() && t.work.is_empty());
    let confirm =
        json!({"proposal_id":t.proposals[0].id,"approve":true,"text":"伪造","bot_id":t.bots[1].id});
    t.resolve_proposal(&confirm, &["codex".into()]).unwrap();
    assert!(t.resolve_proposal(&confirm, &["codex".into()]).is_err());
    assert_eq!(t.goals.len(), 1);
    assert_eq!(t.work.len(), 1);
    assert_eq!(t.proposals[0].goal_id.as_ref(), Some(&t.goals[0].id));
    assert_eq!(t.goals[0].objective, "核对冷启动速度并复测");
    assert_eq!(t.goals[0].owner_id, a.bot_id);
    assert_eq!(t.attempts[1].kind, "work");
    assert_eq!(t.messages.len(), 2);
}

#[test]
fn older_team_records_need_no_proposal_migration() {
    let mut t = setup();
    start_dialog(&mut t, 0);
    let mut legacy = serde_json::to_value(t).unwrap();
    legacy.as_object_mut().unwrap().remove("org_revision");
    legacy.as_object_mut().unwrap().remove("proposals");
    legacy["attempts"][0]
        .as_object_mut()
        .unwrap()
        .remove("org_revision");
    let loaded: Team = serde_json::from_value(legacy).unwrap();
    assert!(loaded.proposals.is_empty());
    assert_eq!(loaded.attempts[0].org_revision, 0);
}

fn propose_schedule(t: &mut Team, bot_index: usize, schedule: Value) -> String {
    let a = start_dialog(t, bot_index);
    t.attempts
        .iter_mut()
        .find(|v| v.id == a.id)
        .unwrap()
        .stop("done", "");
    let draft = json!({"action":"schedule","text":"请确认","schedule":schedule});
    t.propose(&a, serde_json::from_value(draft).unwrap())
        .unwrap();
    t.proposals.last().unwrap().id.clone()
}

fn approve_schedule(t: &mut Team, id: &str) -> Result<()> {
    t.resolve_proposal(&json!({"proposal_id":id,"approve":true}), &["codex".into()])
}

#[test]
fn a_secretary_can_arrange_a_read_only_report_for_a_peer() {
    let mut t = setup();
    let cto = t.bots[0].id.clone();
    t.org(
        "bot.create",
        &json!({"bot":{"role":"秘书","name":"小予","brief":"协助日常汇报","engine":"codex"}}),
        &["codex".into()],
    )
    .unwrap();
    assert!(!t.can_assign(&t.bots[4].id, &cto));
    t.bots[0].memory = "sensitive-notes".into();
    t.push_message(&cto, None, "user", "private-dialog", "previous-turn");
    let request = json!({"op":"create","bot_id":cto,"kind":"report","instruction":"项目风险","time":"09:00","weekdays":[1]});
    let draft = propose_schedule(&mut t, 4, request);
    assert!(t.schedules.is_empty());
    assert_eq!(
        t.proposals[0].schedule_preview.as_ref().unwrap().bot_id,
        cto
    );
    approve_schedule(&mut t, &draft).unwrap();
    assert!(approve_schedule(&mut t, &draft).is_err());
    let plan = t.schedules[0].clone();
    t.schedules[0].next_at = "2020-01-01T00:00:00Z".into();
    assert!(t.scheduled().unwrap());
    assert!(!t.scheduled().unwrap());
    assert_eq!(t.schedules[0].next_at, plan.next_at);
    let report = claim(&mut t);
    assert!(report.report() && !report.write && !t.can_propose(&report));
    assert_eq!(report.bot_id, cto);
    let prompt = t.prompt(&report, "demo").unwrap();
    assert!(prompt.contains("项目风险"));
    for secret in [
        "sensitive-notes",
        "private-dialog",
        "team_propose",
        "recent_proposals",
    ] {
        assert!(!prompt.contains(secret));
    }
    t.schedules[0].next_at = "2020-01-01T00:00:00Z".into();
    t.scheduled().unwrap();
    assert_eq!(t.attempts.iter().filter(|a| a.report()).count(), 1);
    let pause = propose_schedule(&mut t, 4, json!({"op":"pause","schedule_id":plan.id}));
    approve_schedule(&mut t, &pause).unwrap();
    assert!(!t.schedules[0].enabled);
    assert!(t.active_task(report.task_id.as_ref().unwrap()).is_err());
    let update = propose_schedule(
        &mut t,
        4,
        json!({"op":"update","schedule_id":plan.id,"weekdays":[2]}),
    );
    approve_schedule(&mut t, &update).unwrap();
    let rule = &t.schedules[0];
    assert!(!rule.enabled);
    assert_eq!(rule.time, plan.time);
    assert_eq!(rule.weekdays, [2]);
    assert_eq!(rule.text, plan.text);
    let resume = propose_schedule(&mut t, 4, json!({"op":"resume","schedule_id":plan.id}));
    approve_schedule(&mut t, &resume).unwrap();
    assert!(t.schedules[0].enabled);
    let cancel = propose_schedule(&mut t, 4, json!({"op":"cancel","schedule_id":plan.id}));
    approve_schedule(&mut t, &cancel).unwrap();
    assert!(t.schedules.is_empty() && t.goals.is_empty());
}

#[test]
fn recurring_work_and_stale_approvals_are_separate_from_reports() {
    let mut t = setup();
    let owner = t.bots[1].id.clone();
    let plan = json!({"op":"create","bot_id":owner,"kind":"goal","instruction":"验证登录流程","every_minutes":30});
    let proposal = propose_schedule(&mut t, 0, plan.clone());
    t.resolve_proposal(&json!({"proposal_id":proposal,"approve":false}), &[])
        .unwrap();
    assert!(t.schedules.is_empty());
    let proposal = propose_schedule(&mut t, 0, plan);
    approve_schedule(&mut t, &proposal).unwrap();
    let id = t.schedules[0].id.clone();
    let edit = propose_schedule(
        &mut t,
        1,
        json!({"op":"update","schedule_id":id,"every_minutes":60}),
    );
    let other = propose_schedule(
        &mut t,
        0,
        json!({"op":"update","schedule_id":id,"every_minutes":120}),
    );
    approve_schedule(&mut t, &other).unwrap();
    assert!(approve_schedule(&mut t, &edit).is_err());
    assert_eq!(t.pending_count(), 0);
    t.schedules[0].next_at = "2020-01-01T00:00:00Z".into();
    let work = claim(&mut t);
    assert_eq!(work.kind, "work");
    assert_eq!(t.goals.len(), 1);
    assert_eq!(t.goals[0].owner_id, owner);
    assert_eq!(t.goals[0].objective, "验证登录流程");
    assert_eq!(t.schedules[0].every_minutes, 120);
}

fn new_project() -> Team {
    let mut t = Team {
        project_id: new_id(),
        ..Default::default()
    };
    assert!(t.bootstrap("周末指南", &["codex".into()]).unwrap());
    t
}

#[test]
fn onboarding_is_local_idempotent_and_preserves_existing_choices() {
    let mut t = new_project();
    let lead = t.bots[0].id.clone();
    assert_eq!(t.settings.default_bot_id.as_ref(), Some(&lead));
    assert_eq!(t.bots[0].system_role.as_deref(), Some("lead"));
    assert_eq!(t.bots[1].system_role.as_deref(), Some("secretary"));
    assert_eq!(t.bots.len(), 2);
    assert!(t
        .bots
        .iter()
        .all(|b| b.manager_id.is_none() && b.engine == "codex"));
    assert!(t.bots[0].write && !t.bots[1].write);
    assert!(t.attempts.is_empty() && t.schedules.is_empty() && t.goals.is_empty());
    assert_eq!(t.messages.len(), 1);
    assert!(t.messages[0].text.contains("周末指南"));
    assert_eq!(t.messages[0].bot_id, lead);
    assert!(t.leads(&lead) && !t.leads(&t.bots[1].id));
    t.org(
        "bot.update",
        &json!({"bot_id":lead,"bot":{"name":"北辰","system_role":"secretary"}}),
        &[],
    )
    .unwrap();
    assert_eq!(t.bots[0].system_role.as_deref(), Some("lead"));
    let saved = serde_json::to_value(&t).unwrap();
    let mut restored: Team = serde_json::from_value(saved.clone()).unwrap();
    assert!(!restored.bootstrap("改名", &[]).unwrap());
    assert_eq!(serde_json::to_value(restored).unwrap(), saved);
    for id in [lead, t.bots[1].id.clone()] {
        t.org("bot.archive", &json!({"bot_id":id}), &[]).unwrap();
    }
    assert!(!t.bootstrap("已清空", &["codex".into()]).unwrap());
    let mut empty = Team::default();
    assert!(empty.bootstrap("空", &[]).is_err());
    empty.settings.enabled = false;
    assert!(!empty.bootstrap("已停用", &["codex".into()]).unwrap());
    assert!(empty.bots.is_empty());
    let mut legacy = serde_json::to_value(setup()).unwrap();
    legacy.as_object_mut().unwrap().remove("project_brief");
    legacy.as_object_mut().unwrap().remove("brief_revision");
    for bot in legacy["bots"].as_array_mut().unwrap() {
        bot.as_object_mut().unwrap().remove("system_role");
    }
    let mut existing: Team = serde_json::from_value(legacy).unwrap();
    assert!(!existing.bootstrap("原项目", &["codex".into()]).unwrap());
    assert_eq!(existing.bots.len(), 4);
    assert!(existing.bots.iter().all(|b| b.system_role.is_none()));
}

#[test]
fn owner_approves_the_project_brief_and_recruitment_together() {
    let mut t = new_project();
    let a = start_dialog(&mut t, 0);
    let next = "面向亲子家庭的短途路线";
    let draft = json!({"action":"team","text":"首期找编辑","project_brief":next,"changes":[
        {"op":"create","name":"夏禾","role":"编辑","brief":"校对每期内容","manager_id":a.bot_id}
    ]});
    t.propose(&a, serde_json::from_value(draft).unwrap())
        .unwrap();
    assert!(t.project_brief.is_empty());
    assert_eq!(t.bots.len(), 2);
    let mut t: Team = serde_json::from_value(serde_json::to_value(t).unwrap()).unwrap();
    t.resolve_proposal(
        &json!({"proposal_id":t.proposals[0].id,"approve":true}),
        &["codex".into()],
    )
    .unwrap();
    assert_eq!(t.project_brief, next);
    assert_eq!(t.bots.len(), 3);
    assert_eq!(t.bots[2].manager_id.as_ref(), Some(&a.bot_id));
    assert_eq!(t.pending_count(), 0);
    assert!(t.goals.is_empty());
    let mut secretary = start_dialog(&mut t, 1);
    assert!(t.prompt(&secretary, "周末指南").unwrap().contains(next));
    secretary.client_id = "external:query".into();
    assert!(!t.prompt(&secretary, "周末指南").unwrap().contains(next));
    let mut copy = Team {
        project_id: new_id(),
        ..Default::default()
    };
    copy.template(&json!({}), Some(t), &["codex".into()])
        .unwrap();
    assert_eq!(copy.bots[1].system_role.as_deref(), Some("secretary"));
    assert!(copy.project_brief.is_empty() && copy.messages.is_empty());
    assert!(!copy.bots[0].write);
}

#[test]
fn project_edits_retire_only_relevant_drafts_and_block_stale_answers() {
    let mut t = new_project();
    let a = start_dialog(&mut t, 0);
    let make = |s: &str| {
        serde_json::from_value(json!({"action":"brief","project_brief":s,"text":"项目定位"}))
            .unwrap()
    };
    assert!(t.propose(&a, make("   ")).is_err());
    assert!(t.propose(&a, make(&"甲".repeat(8001))).is_err());
    t.propose(&a, make("初稿")).unwrap();
    t.propose(&a, make("修订稿")).unwrap();
    assert_eq!(t.proposals[0].status, "superseded");
    t.propose(
        &a,
        serde_json::from_value(
            json!({"action":"goal","title":"采访","objective":"拟定问题","text":"收集资料"}),
        )
        .unwrap(),
    )
    .unwrap();
    t.set_brief("用户直接改过").unwrap();
    assert_eq!(t.proposals[1].status, "outdated");
    assert_eq!(t.proposals[2].status, "pending");
    assert!(t.propose(&a, make("延迟回复")).is_err());
    assert!(t
        .resolve_proposal(
            &json!({"proposal_id":t.proposals[1].id,"approve":true}),
            &["codex".into()]
        )
        .is_err());
    assert_eq!(t.project_brief, "用户直接改过");
    t.set_brief("").unwrap();
    assert_eq!(t.brief_revision, 2);
}

#[test]
fn suggestions_are_bound_to_a_single_successful_local_reply() {
    let mut t = new_project();
    let bot = t.bots[0].id.clone();
    let request =
        json!({"bot_id":bot,"text":"周末去哪儿？","client_id":"question","predictions":true});
    t.send(&request, false).unwrap();
    let a = claim(&mut t);
    let task = a.task_id.as_deref().unwrap();
    assert!(a.predictions);
    assert!(t.prediction_target(task).is_none());
    t.attempts[0].stop("done", "");
    assert!(t.prediction_target(task).is_none());
    t.push_message(&bot, None, "bot", "去滨河步道。", &a.client_id);
    assert_eq!(
        t.prediction_target(task),
        Some(json!({"project_id":t.project_id,"bot_id":bot,"client_id":a.client_id}))
    );
    let mut disabled = t.clone();
    disabled.attempts[0].predictions = false;
    assert!(disabled.prediction_target(task).is_none());
    let mut changed = t.clone();
    changed.set_brief("新的定位").unwrap();
    assert!(changed.prediction_target(task).is_none());
    let mut card = t.clone();
    card.propose(
        &a,
        serde_json::from_value(json!({"action":"brief","text":"建议","project_brief":"滨河步道"}))
            .unwrap(),
    )
    .unwrap();
    assert!(card.prediction_target(task).is_none());
    t.send(
        &json!({"bot_id":bot,"text":"第二个问题","client_id":"next"}),
        false,
    )
    .unwrap();
    assert!(t.prediction_target(task).is_none());
    let next = claim(&mut t);
    assert_eq!(next.client_id, "next");
    assert!(!next.predictions);
}

#[test]
fn predictions_exclude_external_and_scheduled_messages() {
    let mut t = new_project();
    let bot = t.bots[0].id.clone();
    let p = json!({"bot_id":bot,"text":"query","client_id":"external:query","predictions":true});
    t.send(&p, false).unwrap();
    assert!(!t.attempts[0].predictions);
    let mut attempt = claim(&mut t);
    attempt.predictions = true;
    assert!(!t.can_propose(&attempt));
    attempt.client_id = "schedule:one".to_owned();
    assert!(!t.can_propose(&attempt));
    let mut assigned = new_project();
    assigned.send(&json!({"bot_id":assigned.bots[0].id,"text":"work","client_id":"work","predictions":true}),true).unwrap();
    assert!(!assigned.attempts[0].predictions);
}

#[test]
fn frozen_delivery_survives_working_copy_changes_and_rejects_archive_tampering() -> Result<()> {
    use std::fs;
    let root = std::env::temp_dir().join(new_id());
    let source = root.join("managed").join(new_id());
    fs::create_dir_all(&source)?;
    let root = root.canonicalize()?;
    let mut t = setup();
    t.managed = true;
    let v1 = assign(&mut t, 2, 1);
    let a = claim(&mut t);
    let dir = workspace::prepare(
        &root,
        &t.project_id,
        source.to_str().unwrap(),
        Some(&t.goals[0]),
        None,
        "v1",
    )?;
    t.goals[0].workspace = dir.clone();
    let index = Path::new(&dir).join("index.html");
    fs::write(&index, "v1")?;
    fs::write(Path::new(&dir).join(".env"), "private")?;
    let pending = json!({"action":"deliver","text":"v1","evidence":["index.html"]});
    let manifest = delivery::capture(&root, &t, &a, &pending)?.unwrap();
    act(&mut t, &a, pending)?;
    delivery::record(&mut t, &a, manifest)?;
    let g = t.default_base().unwrap().clone();
    assert_eq!(g.artifacts, ["index.html"]);
    assert_eq!(g.artifact_hashes["index.html"].len(), 64);
    fs::write(&index, "local edit after acceptance")?;
    let v2 = assign(&mut t, 2, 1);
    assert_eq!(t.goal(&v2)?.base_goal_id.as_deref(), Some(v1.as_str()));
    let prepare = |id: &str| {
        workspace::prepare(
            &root,
            &t.project_id,
            source.to_str().unwrap(),
            Some(t.goal(id)?),
            Some(&g),
            id,
        )
    };
    let second = PathBuf::from(prepare(&v2)?);
    assert_eq!(fs::read_to_string(second.join("index.html"))?, "v1");
    assert!(!second.join(".env").exists());
    assert_eq!(fs::read_to_string(&index)?, "local edit after acceptance");
    let archive = root
        .join("team-deliveries")
        .join(&t.project_id)
        .join(&v1)
        .join(&g.delivery_hash);
    fs::rename(archive.join("index.html"), archive.join("other.html"))?;
    let v3 = assign(&mut t, 2, 1);
    assert!(workspace::prepare(
        &root,
        &t.project_id,
        source.to_str().unwrap(),
        Some(t.goal(&v3)?),
        Some(&g),
        "v3"
    )
    .is_err());
    assert!(!second.parent().unwrap().join(&v3).exists());
    fs::remove_dir_all(root)?;
    Ok(())
}

#[test]
fn automatic_continuation_respects_origin_and_access() -> Result<()> {
    let mut t = setup();
    let id = assign(&mut t, 2, 1);
    let a = claim(&mut t);
    act(
        &mut t,
        &a,
        json!({"action":"deliver","text":"ok","evidence":["proof"]}),
    )?;
    t.goals[0].workspace = "legacy".into();
    assert!(t.default_base().is_none());
    t.managed = true;
    assert_eq!(t.default_base().unwrap().id, id);
    for client in ["external:one", "schedule:one", "fresh"] {
        t.send(&json!({"client_id":client,"bot_id":t.bots[2].id,"text":"check","read_only":true,"base_goal_id":null}), true)?;
        assert!(t.goals.last().unwrap().base_goal_id.is_none());
        assert!(!claim(&mut t).write);
        let goal_id = t.goals.last().unwrap().id.clone();
        t.control("goal.cancel", &json!({"goal_id":goal_id}))?;
    }
    t.source_revision += 1;
    assert!(t.default_base().is_none());
    assert!(t.delivery_base(&id).is_err());
    assert!(t
        .send(
            &json!({"client_id":"old","bot_id":t.bots[2].id,"text":"check","base_goal_id":id}),
            true
        )
        .is_err());
    Ok(())
}

#[test]
fn retry_and_reassignment_keep_original_failure_and_do_not_replay_it() -> Result<()> {
    let mut t = setup();
    let goal = assign(&mut t, 2, 1);
    let old = claim(&mut t);
    t.fail(&old, "first failure")?;
    let end = t.attempts[0].finished_at.clone();
    t.control(
        "goal.update",
        &json!({"goal_id":goal, "owner_id": t.bots[0].id}),
    )?;
    let superseded = t.attempts[0].superseded_at.clone();
    assert!(superseded.is_some());
    let owner = claim(&mut t);
    t.fail(&owner, "second failure")?;
    t.control("goal.resume", &json!({"goal_id":goal}))?;
    assert_eq!(t.attempts[0].status, "failed");
    assert_eq!(t.attempts[0].error, "first failure");
    assert_eq!(t.attempts[0].finished_at, end);
    assert_eq!(t.attempts[0].superseded_at, superseded);
    assert_eq!(t.attempts.iter().filter(|a| a.live()).count(), 1);
    let fresh = claim(&mut t);
    assert!(fresh.superseded_at.is_none());
    assert_eq!(fresh.bot_id, owner.bot_id);
    assert_ne!(fresh.id, owner.id);
    Ok(())
}

fn dialog_plan(t: &mut Team, index: usize, plan: Value) -> Result<String> {
    let a = start_dialog(t, index);
    t.attempts
        .iter_mut()
        .find(|v| v.id == a.id)
        .unwrap()
        .stop("done", "");
    t.propose(&a, serde_json::from_value(plan)?)?;
    Ok(t.proposals.last().unwrap().id.clone())
}

#[test]
fn hiring_stages_delivery_and_resolves_new_reviewer_without_authorizing_work() {
    let mut t = new_project();
    let lead = t.bots[0].id.clone();
    let plan = json!({"action":"team","text":"增加验收人","project_brief":"离线工具",
        "changes":[{"op":"create","name":"叶青","role":"QA","brief":"验收","manager_id":lead}],
        "next_step":{"title":"补货工具","objective":"制作离线页面","reviewer_id":"new:0"}});
    let id = dialog_plan(&mut t, 0, plan.clone()).unwrap();
    assert_eq!(t.bots.len(), 2);
    assert_eq!(t.pending_count(), 1);
    approve_schedule(&mut t, &id).unwrap();
    assert!(t.goals.is_empty() && !t.attempts.iter().any(Attempt::live));
    assert_eq!(t.pending_count(), 1);
    let mut restored: Team = serde_json::from_value(serde_json::to_value(&t).unwrap()).unwrap();
    let next = restored.proposals.last().unwrap().id.clone();
    approve_schedule(&mut restored, &next).unwrap();
    assert!(approve_schedule(&mut restored, &next).is_err());
    assert_eq!(restored.goals.len(), 1);
    assert_eq!(
        restored.goals[0].reviewer_id.as_ref(),
        Some(&restored.bots[2].id)
    );
    assert_eq!(restored.goals[0].owner_id, lead);
    assert_eq!(restored.project_brief, "离线工具");
    let mut invalid = new_project();
    let mut bad = plan;
    bad["changes"][0]["manager_id"] = json!(invalid.bots[0].id);
    bad["next_step"]["reviewer_id"] = json!("new:9");
    assert!(dialog_plan(&mut invalid, 0, bad).is_err());
    assert_eq!(invalid.bots.len(), 2);
    assert!(invalid.proposals.is_empty());
}

#[test]
fn confirmed_scope_changes_keep_one_goal_and_reject_stale_or_peer_controls() {
    let mut t = new_project();
    let goal = assign(&mut t, 0, 1);
    let plan = json!({"action":"control","op":"update","target_id":goal,"version":1,
        "text":"变更范围","objective":"公交出行，预算80元"});
    assert!(dialog_plan(&mut t, 1, plan.clone()).is_err());
    let id = dialog_plan(&mut t, 0, plan.clone()).unwrap();
    assert_eq!(t.goals[0].objective, "prepare");
    approve_schedule(&mut t, &id).unwrap();
    assert_eq!(t.goals.len(), 1);
    assert_eq!(t.goals[0].version, 2);
    assert!(dialog_plan(&mut t, 0, plan).is_err());
    for (op, status) in [
        ("pause", "paused"),
        ("resume", "queued"),
        ("cancel", "cancelled"),
    ] {
        let id = dialog_plan(
            &mut t,
            0,
            json!({"action":"control","op":op,"version":2,"target_id":goal,"text":"控制"}),
        )
        .unwrap();
        approve_schedule(&mut t, &id).unwrap();
        assert_eq!(t.goal(&goal).unwrap().status, status);
    }
    assert!(!t.attempts.iter().any(Attempt::live));
}

#[test]
fn reminder_is_local_once_and_cannot_repeat_or_turn_into_work() {
    let mut t = new_project();
    let at = Utc::now() + chrono::Duration::minutes(5);
    let mut change = json!({"op":"create","bot_id":t.bots[1].id,"kind":"reminder","instruction":"查看进展","once_at":at.to_rfc3339()});
    let id = propose_schedule(&mut t, 1, change.clone());
    assert!(t.schedules.is_empty());
    approve_schedule(&mut t, &id).unwrap();
    assert!(!t.scheduled_at(Utc::now()).unwrap());
    change["every_minutes"] = json!(1);
    assert!(t
        .preview_schedule(&serde_json::from_value(change).unwrap())
        .is_err());
    let runs = t.attempts.len();
    assert!(t.scheduled_at(at).unwrap());
    assert!(!t.scheduled_at(at + chrono::Duration::days(1)).unwrap());
    assert_eq!(t.attempts.len(), runs);
    assert!(t.goals.is_empty() && t.schedules.is_empty());
    assert!(t.messages.last().unwrap().text.contains("查看进展"));
}

#[test]
fn a_live_change_cannot_become_a_second_assignment_or_secretary_job() {
    let mut t = new_project();
    let plan = json!({"action":"goal","title":"修改文案","objective":"缩短内容","text":"制作新版"});
    assert!(dialog_plan(&mut t, 1, plan.clone()).is_err());
    let mut a = start_dialog(&mut t, 0);
    a.goal_id = Some(assign(&mut t, 0, 1));
    assert!(t
        .propose(&a, serde_json::from_value(plan).unwrap())
        .is_err());
    assert!(t.proposals.is_empty());
    assert_eq!(t.goals.len(), 1);
}

#[test]
fn secretary_handoff_only_shares_reviewed_text_and_restore_keeps_identity() {
    let mut t = new_project();
    let lead = t.bots[0].id.clone();
    let sec = t.bots[1].id.clone();
    t.push_message(&sec, None, "user", "private-only", "prior");
    let plan =
        json!({"action":"handoff","text":"转交","target_id":lead,"instruction":"请准备修改方案"});
    assert!(dialog_plan(&mut t, 0, plan.clone()).is_err());
    let id = dialog_plan(&mut t, 1, plan).unwrap();
    assert!(!t.attempts.iter().any(Attempt::live));
    approve_schedule(&mut t, &id).unwrap();
    let a = claim(&mut t);
    assert_eq!(a.bot_id, lead);
    assert_eq!(a.kind, "dialog");
    assert_eq!(a.instruction, "请准备修改方案");
    assert!(!t.prompt(&a, "example").unwrap().contains("private-only"));
    assert!(t.goals.is_empty());
    t.org("bot.archive", &json!({"bot_id":sec}), &[]).unwrap();
    t.org("bot.restore", &json!({"bot_id":sec}), &[]).unwrap();
    assert_eq!(
        t.available(&sec).unwrap().system_role.as_deref(),
        Some("secretary")
    );
}
