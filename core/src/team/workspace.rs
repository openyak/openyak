use super::*;
use std::{fs, process::Command};

/// Which files belong in a copy. A delivery reports what it leaves out, apart
/// from caches, so it can never lose a file without saying so.
#[derive(Clone, Copy, PartialEq)]
pub(super) enum Filter {
    /// A user's folder. Skip compiled output next to a build manifest.
    Source,
    /// A delivery. `dist/` and `build/` are often the result itself.
    Delivery,
    /// Rules used before deliveries recorded a format. Only for checking the
    /// digest of an existing delivery that has no frozen archive.
    Legacy,
}

/// Hidden files that are part of a project rather than private or tool state.
const PROJECT_DOTFILES: &[&str] = &[
    ".github",
    ".gitignore",
    ".gitattributes",
    ".gitkeep",
    ".editorconfig",
    ".nojekyll",
    ".htaccess",
    ".well-known",
    ".dockerignore",
    ".npmignore",
    ".nvmrc",
    ".node-version",
    ".python-version",
    ".ruby-version",
    ".tool-versions",
    ".browserslistrc",
    ".env.example",
    ".env.sample",
    ".env.template",
];
const TOOL_CONFIG: &[&str] = &[".eslintrc", ".prettierrc", ".stylelintrc", ".babelrc"];

fn private(name: &str) -> bool {
    name.starts_with("bot-access-")
        || name.starts_with("openyak.db")
        || name == "openyak.before-teams.db"
        || matches!(name, "session_token.json" | "credentials.json")
        || name.ends_with(".pem")
        || name.ends_with(".key")
}

fn has_any(dir: &Path, names: &[&str]) -> bool {
    names.iter().any(|name| dir.join(name).is_file())
}

/// Installed packages and caches can always be recreated.
fn disposable(parent: &Path, name: &str, filter: Filter) -> bool {
    match name {
        "node_modules" | "__pycache__" => true,
        "target" => {
            filter == Filter::Legacy || has_any(parent, &["Cargo.toml", "pom.xml", "build.sbt"])
        }
        "dist" | "build" => match filter {
            Filter::Legacy => true,
            Filter::Delivery => false,
            Filter::Source => has_any(
                parent,
                &[
                    "package.json",
                    "pyproject.toml",
                    "setup.py",
                    "CMakeLists.txt",
                    "build.gradle",
                    "build.gradle.kts",
                    "Makefile",
                    "pubspec.yaml",
                    "Cargo.toml",
                    "go.mod",
                    "meson.build",
                    "settings.gradle",
                    "settings.gradle.kts",
                    "composer.json",
                    "Package.swift",
                ],
            ),
        },
        _ => false,
    }
}

fn hidden(name: &str, filter: Filter) -> bool {
    name.starts_with('.')
        && (filter == Filter::Legacy
            || !(PROJECT_DOTFILES.contains(&name)
                || TOOL_CONFIG.iter().any(|prefix| name.starts_with(prefix))))
}

pub(super) enum Entry {
    Dir,
    File,
    /// Private, hidden, linked or installed. Never copied.
    Withheld,
}

// The checkout is an interference boundary. Runtime permission/sandbox policies
// are still required, even for a detached worktree.
pub(super) fn walk(
    from: &Path,
    filter: Filter,
    remaining: &mut (u64, usize),
    visit: &mut impl FnMut(&Path, Entry) -> Result<()>,
) -> Result<()> {
    for entry in fs::read_dir(from)? {
        let e = entry?;
        let name = e.file_name();
        let kind = e.file_type()?;
        let n = name.to_string_lossy();
        if (kind.is_dir() || filter == Filter::Legacy) && disposable(from, &n, filter) {
            if filter == Filter::Delivery && n != "__pycache__" {
                visit(&e.path(), Entry::Withheld)?;
            }
            continue;
        }
        // Finder metadata and Git's own data are never part of the work.
        if matches!(n.as_ref(), ".DS_Store" | ".git") {
            continue;
        }
        if private(&n) || hidden(&n, filter) || !(kind.is_dir() || kind.is_file()) {
            visit(&e.path(), Entry::Withheld)?;
            continue;
        }
        ensure!(
            remaining.1 > 0,
            tr(
                "Too many files. Use a Git project or a smaller folder.",
                "项目文件过多，请使用 Git 项目或更小的目录"
            )
        );
        remaining.1 -= 1;
        if kind.is_dir() {
            visit(&e.path(), Entry::Dir)?;
            walk(&e.path(), filter, remaining, visit)?;
        } else {
            remaining.0 = remaining.0.checked_sub(e.metadata()?.len()).context(tr(
                "This version exceeds 256 MB. Reduce the project size.",
                "版本文件超过 256 MB，请精简项目文件",
            ))?;
            visit(&e.path(), Entry::File)?;
        }
    }
    Ok(())
}

pub(super) fn ensure_dir(dir: &Path) -> Result<()> {
    // Validate every existing ancestor before creating a child under it.
    if !dir.exists() {
        ensure_dir(
            dir.parent()
                .context(tr("Could not create the workspace.", "无法建立工作目录"))?,
        )?;
        fs::create_dir(dir)?;
    }
    ensure!(
        dir.is_dir() && dir.canonicalize()? == dir,
        tr(
            "The workspace must not redirect to another location.",
            "工作目录不能重定向到其他位置"
        )
    );
    Ok(())
}

/// Bytes and entries in one copy.
pub(super) const COPY_LIMIT: (u64, usize) = (256 * 1024 * 1024, 20_000);

pub(super) fn copy_dir<T>(
    from: &Path,
    temp: &Path,
    filter: Filter,
    publish: impl FnOnce(&Path) -> Result<T>,
) -> Result<T> {
    fs::create_dir(temp)?;
    let result = walk(from, filter, &mut COPY_LIMIT.clone(), &mut |src, entry| {
        let dest = temp.join(src.strip_prefix(from)?);
        match entry {
            Entry::Dir => fs::create_dir(dest)?,
            Entry::File => {
                fs::copy(src, dest)?;
            }
            Entry::Withheld => {}
        }
        Ok(())
    })
    .and_then(|()| publish(temp));
    if result.is_err() {
        let _ = fs::remove_dir_all(temp);
    }
    result
}

pub(super) fn prepare(
    root: &Path,
    project: &str,
    source: &str,
    goal: Option<&Goal>,
    base: Option<&Goal>,
    task: &str,
) -> Result<String> {
    let root = root.canonicalize()?;
    let parent = root.join("team-workspaces").join(project);
    ensure_dir(&parent)?;
    let Some(goal) = goal else {
        let dir = parent.join(task);
        fs::create_dir(&dir)?;
        return Ok(dir.to_string_lossy().into_owned());
    };
    let output = parent.join(&goal.id);
    if !goal.workspace.is_empty() {
        ensure!(
            output.is_dir()
                && output.canonicalize()? == output
                && Path::new(&goal.workspace) == output,
            tr(
                "The working copy moved. Check the original files.",
                "工作副本已移动，请核对原有成果"
            )
        );
        return Ok(goal.workspace.clone());
    }
    let src = Path::new(source)
        .canonicalize()
        .context(tr("Could not read the project folder.", "无法读取项目目录"))?;
    ensure!(
        src.is_dir() && !parent.starts_with(&src),
        tr(
            "The working copy cannot be inside the source folder.",
            "工作副本不能放在输入目录内"
        )
    );
    ensure!(
        !src.starts_with(&root) || src.starts_with(root.join("managed")),
        tr(
            "Choose a project folder outside app data and other goal workspaces.",
            "不能使用应用数据或其他目标的工作副本作为项目目录"
        )
    );
    ensure!(
        !output.exists(),
        tr(
            "An earlier working copy already exists. Check it before continuing.",
            "发现未确认的旧工作副本，请核对后再处理"
        )
    );
    if let Some(base_id) = &goal.base_goal_id {
        let previous = base
            .filter(|b| {
                b.id == *base_id
                    && b.status == "delivered"
                    && b.source_revision == goal.source_revision
            })
            .context(tr(
                "The selected delivery could not be found.",
                "找不到本次选定的已交付版本",
            ))?;
        delivery::inherit(&root, project, previous, &output)?;
    } else if src.join(".git").exists() {
        let result = Command::new("git")
            .current_dir(&src)
            .args([
                "-c",
                "core.hooksPath=/dev/null",
                "worktree",
                "add",
                "--detach",
                "--quiet",
            ])
            .arg(&output)
            .arg("HEAD")
            .env("GIT_TERMINAL_PROMPT", "0")
            .output()?;
        ensure!(
            result.status.success(),
            localized!("Could not create a working copy from HEAD. Check that the repository has a commit. {}", "无法从已提交的 HEAD 创建工作副本。请确认仓库已有提交。{}",
            clip(&String::from_utf8_lossy(&result.stderr), 300))
        );
    } else {
        let temp = parent.join(format!(".preparing-{}", new_id()));
        copy_dir(&src, &temp, Filter::Source, |dir| {
            Ok(fs::rename(dir, &output)?)
        })?;
    }
    Ok(output.to_string_lossy().into_owned())
}
