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
    assert_eq!(t.unknown_word(), None);
    t.claim(&["codex".into()], &Default::default())
        .unwrap()
        .0
        .unwrap()
}
fn act(t: &mut Team, a: &Attempt, input: Value) -> Result<()> {
    assert_eq!(t.unknown_word(), None);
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
    for marker in [
        "private-dialog",
        "private-notes",
        "peer-dialog",
        "shared-notes",
    ] {
        assert!(!public.contains(marker));
    }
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
        json!({"op":"update","bot_id":qa,"name":t.bots[2].name}),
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
    assert_eq!(t.bot(&dev).unwrap().role, tr("Developer", "开发"));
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
fn first_conversation_keeps_the_problem_and_skips_the_ui_greeting() -> Result<()> {
    let mut team = new_project();
    let placeholder = "新项目 · 12月16日";
    team.placeholder_name = Some(placeholder.into());
    let request = "我开了个咖啡店，牛奶老是买多了，挺浪费的，能帮我想想办法吗？";
    let lead = team.bots[0].id.clone();
    team.send(
        &json!({"client_id":new_id(),"bot_id":lead,"text":request,"predictions":true}),
        false,
    )?;
    let first = claim(&mut team);
    let prompt = team.prompt(&first, placeholder)?;
    let context: Value = serde_json::from_str(prompt.lines().last().unwrap())?;
    assert_eq!(context["question"], request);
    assert_eq!(context["chat"], json!([]));
    assert!(!prompt.contains(placeholder));
    assert!(prompt.contains(tr("at most one easy question", "最多问一个")));
    assert!(prompt.contains(tr("Do not assume they need software", "不要默认做软件")));
    assert!(prompt.contains(r#"{"answer":"","next_prompt":null}"#));
    team.attempts[0].stop("done", "");
    team.push_message(&lead, None, "bot", "平时怎么决定买多少？", &first.client_id);
    team.send(
        &json!({"client_id":new_id(),"bot_id":lead,"text":"没记过，就凭感觉。"}),
        false,
    )?;
    let next = claim(&mut team);
    let prompt = team.prompt(&next, placeholder)?;
    let context: Value = serde_json::from_str(prompt.lines().last().unwrap())?;
    assert_eq!(context["chat"][0]["text"], request);
    assert_eq!(context["chat"][1]["text"], "平时怎么决定买多少？");
    assert!(team.goals.is_empty() && team.work.is_empty() && team.proposals.is_empty());
    Ok(())
}

#[test]
fn only_an_approved_goal_can_name_an_untitled_chat_project() -> Result<()> {
    let dir = std::env::temp_dir().join(new_id());
    std::fs::create_dir(&dir)?;
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel();
    let ctx = Arc::new(Ctx {
        store: Store::open(&dir.join("openyak.db"))?,
        out: crate::rpc::Outbound(tx),
        agents: crate::agents::AgentPool::default().with_runtimes(serde_json::from_value(
            json!({"codex":{"command":"unused"}}),
        )?),
        projectless_dir: dir.join("projectless").to_string_lossy().into_owned(),
        permissions: Default::default(),
        elicitations: Default::default(),
    });
    let placeholder = "新项目 · 12月16日";
    let title = "咖啡店牛奶补货表";
    for (auto_name, manual, approve, expected) in [
        (true, None, true, title),
        (true, Some("我的店"), true, "我的店"),
        (false, None, true, placeholder),
        (true, None, false, placeholder),
    ] {
        let request = json!({"name":placeholder,"client_id":format!("{:032x}",ulid::Ulid::new().0),
            "text":"牛奶买太多了，帮我做个简单的表吧。","auto_name":auto_name});
        let project = rpc(&ctx, "team.start", request.clone())?;
        let id = project["id"].as_str().unwrap();
        let (team, _) = change(&ctx, id, |_, t| {
            let first = claim(t);
            t.attempts[0].stop("done", "");
            t.propose(
                &first,
                serde_json::from_value(json!({"action":"goal","title":title,
                    "text":"每天看一眼就知道该买多少。","objective":"记下用量和余量，给出下次购买建议。"}))?,
            )?;
            Ok(((), true))
        })?;
        assert_eq!(ctx.store.get_project(id)?.unwrap().name, placeholder);
        assert!(team.goals.is_empty());
        if let Some(name) = manual {
            ctx.store.rename_project(id, name)?;
        }
        while rx.try_recv().is_ok() {}
        let state = rpc(
            &ctx,
            "proposal.resolve",
            json!({"project_id":id,"proposal_id":team.proposals[0].id,"approve":approve}),
        )?;
        assert_eq!(
            state["goals"].as_array().unwrap().len(),
            usize::from(approve)
        );
        let event: Value = serde_json::from_str(&rx.try_recv()?)?;
        assert_eq!(event["params"]["project_renamed"], expected == title);
        assert_eq!(rpc(&ctx, "team.start", request)?["name"], expected);
        assert_eq!(ctx.store.get_project(id)?.unwrap().path, project["path"]);
    }
    drop(ctx);
    std::fs::remove_dir_all(dir)?;
    Ok(())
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

#[test]
fn live_call_only_shares_from_join_and_never_grants_tools_or_private_context() {
    let mut t = setup();
    let engines = vec!["codex".into()];
    let pm = t.bots[1].id.clone();
    let dev = t.bots[2].id.clone();
    t.bots[2].memory = "MEMORY_SECRET".into();
    t.push_message(&dev, None, "user", "DM_SECRET", "private");
    let start = json!({"op":"start","call_id":"room","members":[pm],"topic":"release"});
    t.call(&start, &engines).unwrap();
    t.call(&start, &engines).unwrap();
    assert_eq!(t.calls.len(), 1);
    let send = |id: &str, bot: &str, text: &str| json!({"op":"say","call_id":"room","client_id":id,"bot_id":bot,"text":text});
    assert!(t.call(&send("q", &dev, "forbidden"), &engines).is_err());
    t.call(&send("q", &pm, "BEFORE_JOIN"), &engines).unwrap();
    let a = claim(&mut t);
    assert!(!t.can_propose(&a) && !a.write);
    t.call(&json!({"op":"stop","call_id":"room"}), &engines)
        .unwrap();
    assert!(t.active_task(a.task_id.as_deref().unwrap()).is_err());
    t.call(
        &json!({"op":"invite","call_id":"room","members":[dev]}),
        &engines,
    )
    .unwrap();
    let request = send("q2", &dev, "AFTER_JOIN");
    t.call(&request, &engines).unwrap();
    t.call(&request, &engines).unwrap();
    let a = claim(&mut t);
    let prompt = t.prompt(&a, "test").unwrap();
    assert!(prompt.contains("AFTER_JOIN"));
    assert!(
        !prompt.contains("BEFORE_JOIN")
            && !prompt.contains("DM_SECRET")
            && !prompt.contains("MEMORY_SECRET")
    );
    t.attempts.last_mut().unwrap().stop("done", "");
    t.call_reply(&a, a.call.as_ref().unwrap(), "reply").unwrap();
    assert_eq!(t.calls[0].lines.len(), 3);
    t.call(&json!({"op":"end","call_id":"room"}), &engines)
        .unwrap();
    assert!(t.call_reply(&a, a.call.as_ref().unwrap(), "late").is_err());
    for (mode, bot) in [("minutes", &pm), ("review", &dev)] {
        t.call(
            &json!({"op":mode,"call_id":"room","bot_id":bot,"client_id":mode}),
            &engines,
        )
        .unwrap();
        let a = claim(&mut t);
        assert!(!t.prompt(&a, "test").unwrap().contains("BEFORE_JOIN"));
        t.attempts.last_mut().unwrap().stop("done", "");
        t.call_reply(&a, a.call.as_ref().unwrap(), mode).unwrap();
    }
    assert_eq!(t.calls[0].lines.len(), 3);
    assert_eq!(t.calls[0].review.as_ref().unwrap().text, "review");
    assert!(!t
        .messages
        .iter()
        .any(|m| m.text == "AFTER_JOIN" || m.text == "review"));
}

#[test]
fn rescheduling_preserves_the_invitation_and_only_rings_at_the_new_time() {
    let mut t = setup();
    let engines = vec!["codex".into()];
    let at = Utc::now() + chrono::Duration::hours(1);
    let later = at + chrono::Duration::hours(1);
    let organizer = t.bots[0].id.clone();
    let member = t.bots[1].id.clone();
    t.call(
        &json!({"op":"start","call_id":"room","members":[organizer],"topic":"old","at":at}),
        &engines,
    )
    .unwrap();
    t.calls[0].invitation_id = Some("invite".into());
    t.calls[0].organizer_id = Some(organizer.clone());
    let edit = json!({"op":"reschedule","call_id":"room","expected_at":at,"at":later,
        "members":[member],"topic":"new","repeat":"weekly"});
    t.call(&edit, &engines).unwrap();
    assert_eq!(t.calls.len(), 1);
    let c = &t.calls[0];
    assert_eq!(c.id, "room");
    assert_eq!(c.invitation_id.as_deref(), Some("invite"));
    assert_eq!(c.organizer_id.as_ref(), Some(&organizer));
    assert_eq!(c.topic, "new");
    assert_eq!(c.status, "scheduled");
    assert_eq!(c.repeat, "weekly");
    assert_eq!(c.at, later);
    assert_eq!(c.members.len(), 1);
    assert_eq!(c.members[0].bot_id, member);
    assert!(t.call(&edit, &engines).is_err());
    let mut cancel = json!({"op":"delete","call_id":"room","expected_at":at});
    assert!(t.call(&cancel, &engines).is_err());
    assert!(!t.ring_calls(at).unwrap());
    assert!(t.ring_calls(later).unwrap());
    assert_eq!(t.calls[0].status, "ringing");
    assert_eq!(t.calls.len(), 2);
    cancel["expected_at"] = json!(later);
    assert!(t.call(&cancel, &engines).is_err());
    let mut stale = edit;
    stale["expected_at"] = json!(later);
    assert!(t.call(&stale, &engines).is_err());
    t.call(&json!({"op":"decline","call_id":"room"}), &engines)
        .unwrap();
    assert!(t.call(&cancel, &engines).is_err());
    t.call(&json!({"op":"delete","call_id":"room"}), &engines)
        .unwrap();
    let next = &t.calls[0];
    assert_eq!(next.repeat, "weekly");
    let cancel = json!({"op":"delete","call_id":next.id,"expected_at":next.at});
    t.call(&cancel, &engines).unwrap();
    assert!(t.calls.is_empty() && t.attempts.is_empty() && t.messages.is_empty());
}

#[test]
fn invalid_calendar_edits_leave_the_original_call_intact() {
    let mut t = setup();
    let engines = vec!["codex".into()];
    let at = Utc::now() + chrono::Duration::hours(1);
    let member = t.bots[0].id.clone();
    t.call(
        &json!({"op":"start","call_id":"room","members":[member],"topic":"old","at":at}),
        &engines,
    )
    .unwrap();
    let before = json!(t.calls);
    let edit = json!({"op":"reschedule","call_id":"room","expected_at":at,
        "at":at + chrono::Duration::days(1),"members":[member],"topic":"new","repeat":"daily"});
    for (field, invalid) in [
        ("expected_at", Value::Null),
        ("at", Value::Null),
        ("at", json!(Utc::now())),
        ("topic", json!("  ")),
        ("repeat", json!("monthly")),
        ("members", json!([])),
        ("members", json!([member, member])),
        ("members", json!([member, "missing"])),
    ] {
        let mut p = edit.clone();
        p[field] = invalid;
        assert!(t.call(&p, &engines).is_err());
        assert_eq!(json!(t.calls), before);
    }
}

#[test]
fn scheduled_call_rings_once_skips_missed_occurrences_and_never_starts_workers() {
    let mut t = setup();
    let at = Utc::now() + chrono::Duration::hours(1);
    t.call(&json!({"op":"start","call_id":"room","members":[t.bots[0].id],"topic":"daily","repeat":"daily","at":at}),&["codex".into()]).unwrap();
    assert!(!t.scheduled_at(Utc::now()).unwrap());
    assert!(t.scheduled_at(at).unwrap());
    assert!(!t.scheduled_at(at).unwrap());
    assert_eq!(t.calls[0].status, "ringing");
    assert_eq!(t.calls.len(), 2);
    t.scheduled_at(at + chrono::Duration::hours(80)).unwrap();
    assert_eq!(t.calls[0].status, "missed");
    assert_eq!(t.calls[1].status, "missed");
    assert_eq!(t.calls[2].status, "scheduled");
    assert_eq!(t.events.iter().filter(|e| e.kind == "call").count(), 1);
    assert!(t.attempts.is_empty());
}

#[test]
fn live_meeting_draft_never_schedules_without_confirmation() {
    let mut team = setup();
    let engines = vec!["codex".into()];
    let pm = team.bots[1].id.clone();
    let name = team.bots[1].name.clone();
    team.call(
        &json!({"op":"start","call_id":"host","topic":"staff","members":[pm]}),
        &engines,
    )
    .unwrap();
    team.call(
        &json!({"op":"plan","call_id":"host","client_id":"ask","text":"schedule PM","bot_id":pm}),
        &engines,
    )
    .unwrap();
    let a = claim(&mut team);
    let turn = a.call.as_ref().unwrap();
    assert!(!team.can_propose(&a));
    assert!(team.prompt(&a, "").unwrap().contains("local_now"));
    team.attempts.last_mut().unwrap().stop("done", "");
    let mut response =
        json!({"members":["unknown"],"topic":"release","repeat":"once","time":"2099-01-01T12:00"});
    assert!(team.call_reply(&a, turn, &response.to_string()).is_err());
    response["members"] = json!([name]);
    team.call_reply(&a, turn, &response.to_string()).unwrap();
    assert_eq!(team.calls.len(), 1);
    let id = json!(team.calls[0].plan)["id"].clone();
    let mut confirm = json!({"op":"start","plan_id":id,"call_id":"new","topic":"release","members":[pm],"at":"2099-01-01T12:00:00Z"});
    team.call(&confirm, &engines).unwrap();
    confirm["call_id"] = json!("duplicate");
    assert!(team.call(&confirm, &engines).is_err());
    assert_eq!(team.calls.len(), 2);
}

#[test]
fn live_voice_is_a_single_fenced_exchange_without_a_worker_or_plan() {
    let mut t = setup();
    let engines = vec!["codex".into()];
    let bot = t.bots[1].clone();
    t.call(
        &json!({"op":"start","call_id":"live","members":[bot.id],"topic":"meeting"}),
        &engines,
    )
    .unwrap();
    let mut msg = json!({"op":"voice","call_id":"live","bot_id":bot.id,"client_id":"one","revision":bot.revision,
        "offset":0,"text":"PM, what would you do?","reply":"Show a pending state."});
    t.call(&msg, &engines).unwrap();
    t.call(&msg, &engines).unwrap();
    assert_eq!(t.calls[0].lines.len(), 2);
    assert_eq!(t.calls[0].lines[1].name, bot.name);
    assert!(t.attempts.is_empty() && t.calls[0].plan.is_none());
    msg["client_id"] = json!("two");
    assert!(t.call(&msg, &engines).is_err());
    msg["offset"] = json!(2);
    msg["bot_id"] = json!(t.bots[0].id);
    assert!(t.call(&msg, &engines).is_err());
    msg["bot_id"] = json!(bot.id);
    msg["interrupted"] = json!(true);
    t.call(&msg, &engines).unwrap();
    assert!(t.calls[0].lines[3].interrupted);
    t.call(&json!({"op":"end","call_id":"live"}), &engines)
        .unwrap();
    assert!(t.call(&msg, &engines).is_err());
}

#[test]
fn room_handoff_requires_a_new_speaker_and_a_current_shared_question() {
    let mut t = setup();
    let engines = vec!["codex".into()];
    let a = t.bots[1].clone();
    let b = t.bots[2].clone();
    let late = t.bots[0].clone();
    t.call(
        &json!({"op":"start","call_id":"room","members":[a.id,b.id],"topic":"standup"}),
        &engines,
    )
    .unwrap();
    t.call(
        &json!({"op":"voice","call_id":"room","bot_id":a.id,"client_id":"q","revision":a.revision,
        "offset":0,"text":"OWNERS_QUESTION","reply":"COLLEAGUE_REPLY"}),
        &engines,
    )
    .unwrap();
    t.call(
        &json!({"op":"invite","call_id":"room","members":[late.id]}),
        &engines,
    )
    .unwrap();
    let handoff = |actor: &str, offset: usize| json!({"op":"respond","call_id":"room","offset":offset,"bot_id":actor,"client_id":format!("next-{actor}-{offset}")});
    assert!(t.call(&handoff(&b.id, 1), &engines).is_err());
    assert!(t.call(&handoff(&a.id, 2), &engines).is_err());
    assert!(t.call(&handoff(&late.id, 2), &engines).is_err());
    t.call(&handoff(&b.id, 2), &engines).unwrap();
    let attempt = claim(&mut t);
    let prompt = t.prompt(&attempt, "test").unwrap();
    assert!(prompt.contains("OWNERS_QUESTION") && prompt.contains("COLLEAGUE_REPLY"));
    assert!(!attempt.write && !t.can_propose(&attempt));
    t.attempts.last_mut().unwrap().stop("done", "");
    t.call_reply(&attempt, attempt.call.as_ref().unwrap(), "reply")
        .unwrap();
    assert!(t.call(&handoff(&b.id, 3), &engines).is_err());
    t.call(&handoff(&a.id, 3), &engines).unwrap();
    let followup = claim(&mut t);
    assert_eq!(followup.bot_id, a.id);
    assert!(t.prompt(&followup, "test").unwrap().contains("reply"));
    assert!(!followup.write && !t.can_propose(&followup));
    t.attempts.last_mut().unwrap().stop("done", "");
    t.call_reply(&followup, followup.call.as_ref().unwrap(), "clarified")
        .unwrap();
    t.call(&voice_reply(&b, 4), &engines).unwrap();
    assert!(t.call(&handoff(&a.id, 5), &engines).is_err());
    assert_eq!(t.calls[0].lines.len(), 5);
}

fn voice_reply(bot: &Bot, offset: usize) -> Value {
    json!({
        "op":"voice_reply", "call_id":"room", "bot_id":bot.id, "client_id":new_id(),
        "revision":bot.revision, "offset":offset, "reply":"Let’s verify the example."
    })
}

#[test]
fn secretary_and_peers_can_speak_without_creating_owner_messages_or_work() {
    let mut t = new_project();
    let engines = vec!["codex".into()];
    let lead = t.bots[0].clone();
    let secretary = t.bots[1].clone();
    t.call(
        &json!({"op":"start","call_id":"room","members":[lead.id,secretary.id],"topic":"sync"}),
        &engines,
    )
    .unwrap();
    assert!(t.call(&voice_reply(&secretary, 0), &engines).is_err());
    let first = json!({
        "op":"voice", "call_id":"room", "client_id":"first", "offset":0,
        "bot_id":secretary.id, "revision":secretary.revision, "text":"Which example?",
        "reply":"What would you suggest?"
    });
    t.call(&first, &engines).unwrap();
    let mut answer = voice_reply(&lead, 2);
    answer["text"] = json!("not another owner question");
    t.call(&answer, &engines).unwrap();
    let mut followup = voice_reply(&secretary, 3);
    followup["interrupted"] = json!(true);
    t.call(&followup, &engines).unwrap();
    for retry in [&first, &answer, &followup] {
        t.call(retry, &engines).unwrap();
    }
    let lines = &t.calls[0].lines;
    assert_eq!(lines.len(), 4);
    assert_eq!(lines.iter().filter(|l| l.bot_id.is_none()).count(), 1);
    assert_eq!(lines[0].text, "Which example?");
    assert_eq!(lines[1].name, secretary.name);
    assert_eq!(lines[2].name, lead.name);
    assert_eq!(lines[2].voice_id.as_deref(), answer["client_id"].as_str());
    assert_eq!(lines[3].voice_id.as_deref(), followup["client_id"].as_str());
    assert!(lines[3].interrupted && lines[3].text.ends_with('…'));
    assert!(t.call(&voice_reply(&lead, 4), &engines).is_err());
    assert!(t.calls[0].plan.is_none() && t.calls.len() == 1);
    assert!(t.attempts.is_empty() && t.goals.is_empty() && t.schedules.is_empty());
    assert_eq!(t.messages.len(), 1); // Only the bootstrap greeting.
}

#[test]
fn voice_reply_checks_the_room_and_the_speaker_before_appending() {
    let mut t = setup();
    let engines = vec!["codex".into()];
    let a = t.bots[0].clone();
    let b = t.bots[1].clone();
    let late = t.bots[2].clone();
    t.call(
        &json!({"op":"start","call_id":"room","members":[a.id,b.id],"topic":"example"}),
        &engines,
    )
    .unwrap();
    t.call(
        &json!({"op":"voice","call_id":"room","client_id":"q","offset":0,"bot_id":a.id,
            "revision":a.revision,"text":"First question","reply":"What do you think?"}),
        &engines,
    )
    .unwrap();
    assert!(t.call(&voice_reply(&late, 2), &engines).is_err());
    t.call(
        &json!({"op":"invite","call_id":"room","members":[late.id]}),
        &engines,
    )
    .unwrap();
    assert!(t.call(&voice_reply(&late, 2), &engines).is_err());
    assert!(t.call(&voice_reply(&a, 2), &engines).is_err());
    let reply = voice_reply(&b, 2);
    for (field, value) in [
        ("client_id", json!(" ")),
        ("revision", json!(b.revision + 1)),
        ("offset", json!(1)),
        ("reply", json!(" ")),
        ("reply", json!("a".repeat(8001))),
        ("interrupted", json!("false")),
    ] {
        let mut invalid = reply.clone();
        invalid[field] = value;
        assert!(t.call(&invalid, &engines).is_err(), "{field}");
    }
    assert!(t.call(&reply, &[]).is_err());
    t.bots[1].paused = true;
    assert!(t.call(&reply, &engines).is_err());
    t.bots[1].paused = false;
    t.bots[1].model = "explicit".into();
    assert!(t.call(&reply, &engines).is_err());
    t.bots[1].model.clear();
    t.settings.enabled = false;
    assert!(t.call(&reply, &engines).is_err());
    t.settings.enabled = true;
    t.call(
        &json!({"op":"respond","call_id":"room","client_id":"worker","bot_id":b.id,"offset":2}),
        &engines,
    )
    .unwrap();
    assert!(t.call(&reply, &engines).is_err());
    assert_eq!(t.calls[0].lines.len(), 2);
    t.call(&json!({"op":"end","call_id":"room"}), &engines)
        .unwrap();
    assert!(t.call(&reply, &engines).is_err());
}

#[test]
fn voice_round_allows_direct_followups_but_caps_each_member_and_the_whole_round() {
    let mut t = setup();
    let engines = vec!["codex".into()];
    let [a, b, c, late] = [0, 1, 2, 3].map(|i| t.bots[i].clone());
    t.call(
        &json!({"op":"start","call_id":"room","members":[a.id,b.id,c.id],"topic":"sync"}),
        &engines,
    )
    .unwrap();
    let ask = |offset: usize| {
        json!({"op":"voice","call_id":"room","client_id":new_id(),
        "offset":offset,"bot_id":a.id,"revision":a.revision,"text":"Question","reply":"Your turn?"})
    };
    t.call(&ask(0), &engines).unwrap();
    t.call(&voice_reply(&b, 2), &engines).unwrap();
    t.call(&voice_reply(&a, 3), &engines).unwrap();
    t.call(&voice_reply(&b, 4), &engines).unwrap();
    assert!(t.call(&voice_reply(&a, 5), &engines).is_err()); // A already spoke twice.
    t.call(
        &json!({"op":"invite","call_id":"room","members":[late.id]}),
        &engines,
    )
    .unwrap();
    t.call(&voice_reply(&c, 5), &engines).unwrap();
    assert!(t.call(&voice_reply(&late, 6), &engines).is_err());
    t.call(&ask(6), &engines).unwrap();
    for (offset, bot) in [(8, &b), (9, &c), (10, &a), (11, &late), (12, &b)] {
        t.call(&voice_reply(bot, offset), &engines).unwrap();
    }
    assert!(t.call(&voice_reply(&c, 13), &engines).is_err()); // 4 members + 2 exchanges.
    assert!(t.call(
        &json!({"op":"respond","call_id":"room","client_id":"overflow","bot_id":late.id,"offset":13}),
        &engines,
    ).is_err());
    assert_eq!(t.calls[0].lines.len(), 13);
}

#[test]
fn build_output_is_delivered_reviewed_and_never_dropped_silently() -> Result<()> {
    use std::fs;
    let root = std::env::temp_dir().join(new_id());
    let source = root.join("managed").join(new_id());
    fs::create_dir_all(&source)?;
    let root = root.canonicalize()?;
    let mut t = setup();
    t.managed = true;
    assign(&mut t, 2, 1);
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
    let d = Path::new(&dir);
    for folder in ["dist", "build", "node_modules/x"] {
        fs::create_dir_all(d.join(folder))?;
    }
    fs::write(d.join("package.json"), "{}")?;
    fs::write(d.join("dist/index.html"), "v1")?;
    fs::write(d.join("build/report.csv"), "v1")?;
    fs::write(d.join(".gitignore"), "node_modules")?;
    fs::write(d.join(".env"), "private")?;
    fs::write(d.join(".env.example"), "KEY=")?;
    fs::write(d.join("node_modules/x/index.js"), "")?;

    // The Bot learns during its turn that a cited file would be left out.
    let cites = |evidence: &str| {
        delivery::check_evidence(
            &root,
            &t,
            &a,
            &json!({"action":"deliver","text":"ok","evidence":[evidence]}),
        )
    };
    assert!(cites("Saved `./.env`.").is_err());
    assert!(cites("Copy .env.example, then open dist/index.html").is_ok());
    for folder in [".output", ".venv"] {
        fs::create_dir_all(d.join(folder))?;
    }
    fs::write(d.join(".output/report.md"), "result")?;
    assert!(cites("Report: .output/report.md").is_err());
    // A command that only runs from such a folder is not a cited result.
    use std::os::unix::fs::PermissionsExt;
    fs::write(d.join(".venv/pytest"), "")?;
    fs::set_permissions(d.join(".venv/pytest"), fs::Permissions::from_mode(0o755))?;
    assert!(cites("Ran .venv/pytest and node_modules/x/missing").is_ok());
    fs::remove_dir_all(d.join(".output"))?;
    fs::remove_dir_all(d.join(".venv"))?;
    // So does a delivery that is too large to save.
    let large = d.join("build/app.bin");
    fs::File::create(&large)?.set_len(300 * 1024 * 1024)?;
    assert!(cites("dist/index.html")
        .unwrap_err()
        .to_string()
        .contains("256 MB"));
    fs::remove_file(large)?;

    let pending = json!({"action":"deliver","text":"ok","evidence":["dist/index.html"]});
    let first = delivery::capture(&root, &t, &a, &pending)?.unwrap();
    assert_eq!(
        first.files.keys().collect::<Vec<_>>(),
        [
            ".env.example",
            ".gitignore",
            "build/report.csv",
            "dist/index.html",
            "package.json"
        ]
    );
    assert_eq!(first.omitted, [".env", "node_modules"]);
    // A reviewer cannot approve build output that changed after submission.
    fs::write(d.join("dist/index.html"), "changed")?;
    assert_ne!(
        delivery::capture(&root, &t, &a, &pending)?.unwrap().hash,
        first.hash
    );
    act(&mut t, &a, pending)?;
    let hash = first.hash.clone();
    delivery::record(&mut t, &a, first)?;
    assert_eq!(t.goals[0].artifacts[0], "dist/index.html");
    assert_eq!(t.goals[0].omitted, [".env", "node_modules"]);

    // The next version starts with everything the owner received.
    let next = root.join("next");
    delivery::inherit(&root, &t.project_id, &t.goals[0], &next)?;
    assert_eq!(fs::read_to_string(next.join("dist/index.html"))?, "v1");
    assert_eq!(t.goals[0].delivery_hash, hash);
    fs::remove_dir_all(root)?;
    Ok(())
}

#[test]
fn deliveries_recorded_before_the_format_change_can_still_be_continued() -> Result<()> {
    use sha2::{Digest, Sha256};
    use std::fs;
    let root = std::env::temp_dir().join(new_id());
    let goal = new_id();
    let dir = root.join("team-workspaces/p").join(&goal);
    fs::create_dir_all(dir.join("dist"))?;
    let root = root.canonicalize()?;
    let dir = root.join("team-workspaces/p").join(&goal);
    fs::write(dir.join("a.txt"), "a")?;
    fs::write(dir.join(".gitignore"), "dist")?;
    fs::write(dir.join("dist/a.js"), "a")?;
    // What the previous version stored for this folder: a.txt alone.
    let mut tree = Sha256::new();
    tree.update(5u64.to_be_bytes());
    tree.update("a.txt");
    tree.update(format!("{:x}", Sha256::digest("a")));
    let base = Goal {
        id: goal,
        workspace: dir.to_string_lossy().into_owned(),
        delivery_hash: format!("{:x}", tree.finalize()),
        ..Default::default()
    };
    delivery::inherit(&root, "p", &base, &root.join("next"))?;
    assert!(root.join("next/a.txt").is_file());
    fs::remove_dir_all(root)?;
    Ok(())
}

#[test]
fn goals_stop_at_the_token_limit_and_ignore_cached_context() {
    let used = |usage: Value| {
        let attempt = Attempt {
            usage,
            ..Default::default()
        };
        attempt.tokens()
    };
    // Codex: cached input is part of the input. Claude: it is reported apart.
    assert_eq!(
        used(
            json!({"totalTokens":1_050,"inputTokens":1_000,"cachedInputTokens":900,"outputTokens":50})
        ),
        150
    );
    assert_eq!(
        used(
            json!({"input_tokens":10,"cache_creation_input_tokens":90,"cache_read_input_tokens":5_000,"output_tokens":50})
        ),
        150
    );
    assert_eq!(used(Value::Null), 0);

    let mut t = setup();
    let old: Settings = {
        let mut saved = serde_json::to_value(&t.settings).unwrap();
        saved.as_object_mut().unwrap().remove("max_ktokens");
        serde_json::from_value(saved).unwrap()
    };
    assert_eq!(old.max_ktokens, 0);
    assign(&mut t, 0, 1);
    let target = t.bots[1].id.clone();
    let first = claim(&mut t);
    act(
        &mut t,
        &first,
        json!({"action":"delegate","text":"Do it","target_id":target}),
    )
    .unwrap();
    let run = t.attempts.iter_mut().find(|a| a.id == first.id).unwrap();
    run.usage = json!({"inputTokens":4_000,"outputTokens":1_000});
    t.settings.max_ktokens = 5;
    let next = |t: &mut Team| t.claim(&["codex".into()], &Default::default()).unwrap().0;
    assert!(next(&mut t).is_none());
    assert_eq!(t.goals[0].status, "paused");
    t.settings.max_ktokens = 6;
    t.control("goal.resume", &json!({"goal_id":t.goals[0].id}))
        .unwrap();
    assert!(next(&mut t).is_some());
}

/// A goal of one Bot, awaiting `reviewer`, with its working copy in `root`.
fn submitted(t: &mut Team, root: &Path, files: &[(&str, &str)]) -> Result<(PathBuf, Attempt)> {
    use std::fs;
    assign(t, 2, 1);
    let a = claim(t);
    let dir = root
        .join("team-workspaces")
        .join(&t.project_id)
        .join(&t.goals[0].id);
    for (name, text) in files {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap())?;
        fs::write(path, text)?;
    }
    t.goals[0].workspace = dir.to_string_lossy().into_owned();
    Ok((dir, a))
}

#[test]
fn an_approval_still_covers_files_submitted_before_the_update() -> Result<()> {
    use std::fs;
    let root = std::env::temp_dir().join(new_id());
    fs::create_dir_all(&root)?;
    let root = root.canonicalize()?;
    for managed in [true, false] {
        let mut t = setup();
        t.managed = managed;
        let (dir, a) = submitted(
            &mut t,
            &root,
            &[("a.txt", "a"), (".gitignore", "x"), ("dist/a.js", "a")],
        )?;
        // The digest of a.txt alone, as the previous version stored it.
        use sha2::{Digest, Sha256};
        let mut tree = Sha256::new();
        tree.update(5u64.to_be_bytes());
        tree.update("a.txt");
        tree.update(format!("{:x}", Sha256::digest("a")));
        t.work[0].candidate_hash = format!("{:x}", tree.finalize());
        let approve = json!({"action":"review","approved":true,"text":"ok"});
        assert!(delivery::capture(&root, &t, &a, &approve)?.is_some());
        fs::write(dir.join("a.txt"), "changed")?;
        let error = delivery::capture(&root, &t, &a, &approve).err().unwrap();
        assert!(error.is::<delivery::ReviewChanged>());
    }
    fs::remove_dir_all(root)?;
    Ok(())
}

#[test]
fn build_output_of_an_imported_project_is_named_but_not_carried_on() -> Result<()> {
    use std::fs;
    let root = std::env::temp_dir().join(new_id());
    fs::create_dir_all(&root)?;
    let root = root.canonicalize()?;
    let mut t = setup();
    let (dir, a) = submitted(
        &mut t,
        &root,
        &[
            ("package.json", "{}"),
            ("src/a.ts", "a"),
            ("dist/a.js", "a"),
            ("dist/b.js", "b"),
        ],
    )?;
    let deliver = json!({"action":"deliver","text":"ok","evidence":["Open dist/a.js"]});
    let manifest = delivery::capture(&root, &t, &a, &deliver)?.unwrap();
    act(&mut t, &a, deliver)?;
    delivery::record(&mut t, &a, manifest)?;
    assert_eq!(t.goals[0].artifacts, ["dist/a.js"]);
    // Building again does not make the delivery look tampered with.
    fs::write(dir.join("dist/b.js"), "rebuilt")?;
    delivery::inherit(&root, &t.project_id, &t.goals[0], &root.join("next"))?;
    assert!(root.join("next/src/a.ts").is_file() && !root.join("next/dist").exists());
    fs::remove_dir_all(root)?;
    Ok(())
}

#[test]
fn a_long_file_list_starts_with_the_files_people_open() -> Result<()> {
    let mut t = setup();
    t.managed = true;
    let root = std::env::temp_dir().join(new_id());
    std::fs::create_dir_all(&root)?;
    let (_, a) = submitted(&mut t, &root.canonicalize()?, &[("report.docx", "a")])?;
    act(
        &mut t,
        &a,
        json!({"action":"deliver","text":"ok","evidence":["dist/7.js"]}),
    )?;
    let mut manifest = delivery::Manifest::default();
    for i in 0..200 {
        manifest.files.insert(format!("dist/{i}.js"), "x".into());
        manifest.omitted.push(format!(".cache-{i}"));
    }
    manifest.files.insert("report.docx".into(), "x".into());
    delivery::record(&mut t, &a, manifest)?;
    let g = &t.goals[0];
    assert_eq!(g.artifacts[..2], ["dist/7.js", "report.docx"]);
    assert_eq!((g.artifacts.len(), g.unlisted), (128, 73));
    assert_eq!((g.omitted.len(), g.omitted_count), (32, 200));
    std::fs::remove_dir_all(root)?;
    Ok(())
}

#[test]
fn a_stopped_run_counts_what_it_last_reported() {
    let mut message: crate::store::Message = serde_json::from_value(json!({
        "id":"m", "task_id":"t", "role":"assistant", "agent":"codex", "created_at":"",
        "status":"error", "duration_ms":null, "parts":[],
    }))
    .unwrap();
    assert!(runtime::spent(&message, &Value::Null).is_null());
    message.parts = vec![
        Part::Event {
            kind: "usage.updated".into(),
            data: json!({"tokenUsage":{"total":{"inputTokens":900}},"turnUsage":{"inputTokens":40}}),
        },
        Part::Error {
            message: "stopped".into(),
        },
    ];
    assert_eq!(
        runtime::spent(&message, &json!({})),
        json!({"inputTokens":40})
    );
    message.usage = Some(json!({"inputTokens":50}));
    assert_eq!(
        runtime::spent(&message, &json!({})),
        json!({"inputTokens":50})
    );
}
