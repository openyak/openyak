//! Working copies live outside SQLite, so they need their own end of life.
//! Only paths Core created are removed, and never on the strength of a missing
//! database row: a reset or restored database must not erase deliveries.
use super::*;
use std::{fs, process::Command};

/// Written before a project's files are removed, so a crash halfway through
/// finishes at the next start.
const DELETED: &str = ".openyak-deleted";

fn project_dirs(root: &Path, project: &str) -> [PathBuf; 2] {
    ["team-workspaces", "team-deliveries"].map(|dir| root.join(dir).join(project))
}

fn segment(id: &str) -> bool {
    !id.is_empty() && !id.starts_with('.') && !id.contains(['/', '\\', ':', '\0'])
}

fn own(dir: &Path) -> bool {
    dir.is_dir() && dir.canonicalize().is_ok_and(|real| real == dir)
}

/// A checkout made with `git worktree add` is also listed in the user's
/// repository. Remove that entry too, without touching any other worktree.
fn detach(dir: &Path) {
    let Ok(link) = fs::read_to_string(dir.join(".git")) else {
        return;
    };
    let Some(common) = link
        .trim()
        .strip_prefix("gitdir: ")
        .map(Path::new)
        .filter(|admin| {
            admin
                .parent()
                .is_some_and(|p| p.file_name().is_some_and(|n| n == "worktrees"))
        })
        .and_then(|admin| admin.parent()?.parent())
    else {
        return;
    };
    let result = Command::new("git")
        .arg("--git-dir")
        .arg(common)
        .args(["worktree", "remove", "--force"])
        .arg(dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .output();
    match result {
        Ok(out) if out.status.success() => {}
        Ok(out) => warn!(
            "remove worktree: {}",
            clip(&String::from_utf8_lossy(&out.stderr), 300)
        ),
        Err(e) => warn!("remove worktree: {e}"),
    }
}

fn erase(dirs: &[PathBuf; 2]) {
    for dir in dirs.iter().filter(|dir| own(dir)) {
        let mut left = false;
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let (path, name) = (entry.path(), entry.file_name());
            if name == DELETED {
                continue;
            }
            let removed = if entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                detach(&path);
                if path.exists() {
                    fs::remove_dir_all(path)
                } else {
                    Ok(())
                }
            } else {
                fs::remove_file(path)
            };
            if let Err(e) = removed {
                warn!("remove project files: {e}");
                left = true;
            }
        }
        // The marker goes last. While it is there, the next start tries again.
        if !left {
            if let Err(e) = fs::remove_dir_all(dir) {
                warn!("remove project files: {e}");
            }
        }
    }
}

/// After the project's rows are gone. The source folder is the user's own. An
/// app-supplied one is removed only if nothing was ever put in it.
pub(crate) fn project_deleted(ctx: &Ctx, project: &str, source: &str) {
    let Ok(root) = data_root(ctx).and_then(|dir| Ok(dir.canonicalize()?)) else {
        return;
    };
    if !segment(project) {
        return;
    }
    let dirs = project_dirs(&root, project);
    for dir in dirs.iter().filter(|dir| own(dir)) {
        if let Err(e) = fs::write(dir.join(DELETED), "") {
            warn!("mark deleted project: {e}");
        }
    }
    erase(&dirs);
    if let Ok(source) = Path::new(source).canonicalize() {
        if source.parent() == Some(root.join("managed").as_path()) {
            let _ = fs::remove_dir(source);
        }
    }
}

/// A conversation has no files of its own, only an empty directory to run in.
/// Goal copies are named after the goal and never match.
pub(crate) fn conversation_ended(cwd: &str, task: &str) {
    let dir = Path::new(cwd);
    if is_internal(task) && dir.ends_with(Path::new(task)) && own(dir) {
        if let Err(e) = fs::remove_dir_all(dir) {
            warn!(task, "remove conversation directory: {e}");
        }
    }
}

/// Core holds the data directory lock, so nothing here can still be in use.
pub(super) fn sweep(root: &Path) {
    let Ok(root) = root.canonicalize() else {
        return;
    };
    for parent in ["team-workspaces", "team-deliveries"] {
        for project in fs::read_dir(root.join(parent))
            .into_iter()
            .flatten()
            .flatten()
        {
            let dir = project.path();
            if !own(&dir) {
                continue;
            }
            if dir.join(DELETED).is_file() {
                if let Some(id) = project.file_name().to_str().filter(|id| segment(id)) {
                    erase(&project_dirs(&root, id));
                }
                continue;
            }
            // Deliveries hold interrupted captures one level down, per goal.
            let mut nested = vec![dir.clone()];
            if parent == "team-deliveries" {
                nested = fs::read_dir(&dir)
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|goal| goal.path())
                    .filter(|goal| own(goal))
                    .collect();
            }
            for entry in nested
                .iter()
                .flat_map(|dir| fs::read_dir(dir).into_iter().flatten().flatten())
            {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                if ["team-", ".preparing-", ".pending-"]
                    .iter()
                    .any(|prefix| name.starts_with(prefix))
                    && own(&entry.path())
                {
                    let _ = fs::remove_dir_all(entry.path());
                }
            }
        }
    }
}

#[test]
fn deleting_a_project_removes_its_copies_and_the_worktree_entry_only() -> Result<()> {
    let base = std::env::temp_dir().join(new_id());
    let (root, repo) = (base.join("data"), base.join("repo"));
    fs::create_dir_all(&root)?;
    fs::create_dir_all(&repo)?;
    let (root, repo) = (root.canonicalize()?, repo.canonicalize()?);
    let git = |args: &[&str]| -> Result<String> {
        let out = Command::new("git")
            .current_dir(&repo)
            .args(["-c", "user.name=t", "-c", "user.email=t@example.com"])
            .args(args)
            .output()?;
        ensure!(out.status.success(), "git {args:?}");
        Ok(String::from_utf8(out.stdout)?)
    };
    fs::write(repo.join("a.txt"), "a")?;
    git(&["init", "-q"])?;
    git(&["add", "."])?;
    git(&["commit", "-qm", "first"])?;
    let theirs = base.canonicalize()?.join("theirs");
    git(&[
        "worktree",
        "add",
        "-q",
        "--detach",
        theirs.to_str().unwrap(),
    ])?;

    let goal = Goal {
        id: new_id(),
        ..Default::default()
    };
    let source = repo.to_str().unwrap();
    let copy = workspace::prepare(&root, "p", source, Some(&goal), None, "team-1")?;
    fs::write(Path::new(&copy).join("draft.txt"), "uncommitted")?;
    let talk = workspace::prepare(&root, "p", source, None, None, "team-2")?;
    let other = workspace::prepare(&root, "q", source, Some(&goal), None, "team-3")?;
    let lost = workspace::prepare(&root, "q", source, None, None, "team-4")?;
    fs::create_dir_all(root.join("team-deliveries/q/g/.pending-1"))?;
    fs::create_dir_all(root.join("team-deliveries/q/g/abc"))?;
    assert_eq!(git(&["worktree", "list"])?.lines().count(), 4);

    conversation_ended(&copy, "team-1");
    conversation_ended(&talk, "team-2");
    assert!(Path::new(&copy).is_dir() && !Path::new(&talk).exists());

    // A deletion that could not finish keeps its marker for the next start.
    use std::os::unix::fs::PermissionsExt;
    let locked = Path::new(&copy).with_file_name("locked");
    fs::create_dir(&locked)?;
    fs::write(locked.join("a"), "")?;
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o555))?;
    fs::write(root.join("team-workspaces/p").join(DELETED), "")?;
    sweep(&root);
    assert!(!Path::new(&copy).exists() && locked.join("a").is_file());
    assert!(root.join("team-workspaces/p").join(DELETED).is_file());
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o755))?;
    sweep(&root);
    assert!(!root.join("team-workspaces/p").exists());
    assert!(Path::new(&other).is_dir() && !Path::new(&lost).exists());
    assert!(root.join("team-deliveries/q/g/abc").is_dir());
    assert!(!root.join("team-deliveries/q/g/.pending-1").exists());
    assert_eq!(git(&["worktree", "list"])?.lines().count(), 3);
    assert!(theirs.join("a.txt").is_file() && repo.join("a.txt").is_file());
    fs::remove_dir_all(base)?;
    Ok(())
}
