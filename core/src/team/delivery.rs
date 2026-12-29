//! A continued goal gets its own copy. No goal ever runs directly in a previous
//! goal's workspace, and publication never updates the user's source directory.
use super::*;
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, io};
use workspace::{Entry, Filter};

/// Deliveries before this had build output and project dotfiles left out.
const FORMAT: u8 = 1;

// digest_tree hashes the empty byte stream for a delivery with no files.
const EMPTY_TREE: &str = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

impl Team {
    pub(super) fn delivery_base(&self, id: &str) -> Result<&Goal> {
        let g = self.goal(id)?;
        ensure!(
            self.version_available(g) || self.text_delivery(g),
            tr(
                "Choose a delivery from the current project folder.",
                "请从当前项目目录下已交付的版本中选择"
            )
        );
        Ok(g)
    }

    fn local_delivery(&self, g: &Goal) -> bool {
        g.status == "delivered"
            && !g.workspace.is_empty()
            && g.source_revision == self.source_revision
            && !g.client_id.starts_with("external:")
            && !g.client_id.starts_with("schedule:")
    }

    pub(super) fn text_delivery(&self, g: &Goal) -> bool {
        self.managed
            && self.local_delivery(g)
            && !g.read_only
            && g.delivery_hash == EMPTY_TREE
            && g.artifacts.is_empty()
            && g.artifact_hashes.is_empty()
            && !g.result.trim().is_empty()
    }

    fn version_available(&self, g: &Goal) -> bool {
        // Imported projects list only named files. Legacy versions have no
        // manifest. A read-only check can be followed back to its source.
        self.local_delivery(g)
            && (g.read_only
                || !self.managed
                || !g.artifacts.is_empty()
                || g.delivery_hash.is_empty())
    }

    pub(super) fn default_base(&self) -> Option<&Goal> {
        if !self.managed {
            return None;
        }
        self.goals
            .iter()
            // A text response is context only when explicitly selected.
            .filter(|g| !g.read_only && self.version_available(g))
            .max_by_key(|g| &g.updated_at)
    }
}

#[derive(Default)]
pub(super) struct Manifest {
    pub hash: String,
    pub files: BTreeMap<String, String>,
    /// Private, hidden or linked entries that were left out.
    pub omitted: Vec<String>,
}

fn digest_tree(dir: &Path, filter: Filter) -> Result<Manifest> {
    let mut files = BTreeMap::new();
    workspace::walk(
        dir,
        filter,
        // Limits are enforced when copying. An imported Git checkout may be
        // larger and is hashed in-place without allocating a second checkout.
        &mut (u64::MAX, usize::MAX),
        &mut |path, entry| {
            if !matches!(entry, Entry::File) {
                return Ok(());
            }
            let rel = path.strip_prefix(dir)?.to_str().context(tr(
                "File name is not valid UTF-8.",
                "文件名不是有效的 UTF-8",
            ))?;
            let mut file = fs::File::open(path)?;
            let mut hash = Sha256::new();
            io::copy(&mut file, &mut hash)?;
            let name = rel.replace(std::path::MAIN_SEPARATOR, "/");
            files.insert(name, format!("{:x}", hash.finalize()));
            Ok(())
        },
    )?;
    // Hash length-prefixed, sorted paths as well as contents so renames count.
    let mut tree = Sha256::new();
    for (name, sha) in &files {
        tree.update((name.len() as u64).to_be_bytes());
        tree.update(name.as_bytes());
        tree.update(sha.as_bytes());
    }
    Ok(Manifest {
        hash: format!("{:x}", tree.finalize()),
        files,
        omitted: vec![],
    })
}

fn omitted(dir: &Path) -> Result<Vec<String>> {
    let mut names = vec![];
    workspace::walk(
        dir,
        Filter::Delivery,
        &mut (u64::MAX, usize::MAX),
        &mut |path, entry| {
            if matches!(entry, Entry::Withheld) {
                let rel = path.strip_prefix(dir)?.to_string_lossy();
                names.push(rel.replace(std::path::MAIN_SEPARATOR, "/"));
            }
            Ok(())
        },
    )?;
    names.sort_unstable();
    Ok(names)
}

/// The Bot can still fix a submission while its turn is open. Refuse one that
/// cites a file which would not reach the owner. Runs outside the store lock.
pub(super) fn check_evidence(root: &Path, team: &Team, a: &Attempt, value: &Value) -> Result<()> {
    if !team.managed || !matches!(value["action"].as_str(), Some("deliver" | "submit")) {
        return Ok(());
    }
    let Some(w) = a.work_id.as_deref().and_then(|id| team.item(id).ok()) else {
        return Ok(());
    };
    let dir = workspace_dir(
        &root.canonicalize()?,
        &team.project_id,
        team.goal(&w.goal_id)?,
    )?;
    let withheld = omitted(&dir)?;
    let cited = value["evidence"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .find_map(|item| {
            // Match whole paths so ".env" does not flag ".env.example".
            item.split(|c: char| {
                c.is_whitespace() || "`'\"()[]<>,;:，。；：、（）「」“”".contains(c)
            })
            .map(|word| word.trim_start_matches("./").trim_end_matches(['.', '/']))
            .find(|word| withheld.iter().any(|name| name == word))
        });
    if let Some(name) = cited {
        bail!(localized!(
            "“{name}” would not be delivered. Hidden, private and linked files are left out. Save the result under an ordinary file name, or remove it from evidence if it is not part of the result.",
            "“{name}”不会进入交付。隐藏文件、私密文件和链接会被排除。请用普通文件名保存成果，若它不属于成果，请从 evidence 中移除。"
        ));
    }
    Ok(())
}

fn workspace_dir(root: &Path, project: &str, goal: &Goal) -> Result<PathBuf> {
    let dir = root.join("team-workspaces").join(project).join(&goal.id);
    ensure!(
        dir == Path::new(&goal.workspace) && dir.is_dir() && dir.canonicalize()? == dir,
        tr(
            "The delivery moved or belongs to another project. Check the original files.",
            "交付副本已移动或不属于此项目，请先核对原版"
        )
    );
    Ok(dir)
}

fn version_dir(root: &Path, project: &str, id: &str) -> PathBuf {
    root.join("team-deliveries").join(project).join(id)
}

// Run outside the SQLite lock. Only the successful completion transaction
// publishes this content hash. Interrupted captures cannot become a baseline.
pub(super) fn capture(
    root: &Path,
    team: &Team,
    a: &Attempt,
    pending: &Value,
) -> Result<Option<Manifest>> {
    let Some(wid) = a.work_id.as_deref() else {
        return Ok(None);
    };
    let w = team.item(wid)?;
    let review = pending["action"] == "review" && pending["approved"] == true;
    if w.parent_id.is_some() || !(pending["action"] == "deliver" || review) {
        return Ok(None);
    }
    let g = team.goal(&w.goal_id)?;
    let root = root.canonicalize()?;
    let dir = workspace_dir(&root, &team.project_id, g)?;
    let publish = review || w.reviewer_id.is_none();
    let manifest = if team.managed && publish && !g.read_only {
        let versions = version_dir(&root, &team.project_id, &g.id);
        workspace::ensure_dir(&versions)?;
        let temp = versions.join(format!(".pending-{}", new_id()));
        workspace::copy_dir(&dir, &temp, Filter::Delivery, |prepared| {
            let mut m = digest_tree(prepared, Filter::Delivery)?;
            m.omitted = omitted(&dir)?;
            verify_review(w, review, &m)?;
            let target = versions.join(&m.hash);
            if target.exists() {
                ensure!(
                    target.canonicalize()? == target
                        && digest_tree(&target, Filter::Delivery)?.hash == m.hash,
                    tr(
                        "This saved version has changed and cannot be overwritten.",
                        "已保存的交付版本发生变动，不能覆盖"
                    )
                );
                fs::remove_dir_all(prepared)?;
            } else {
                fs::rename(prepared, target)?;
            }
            Ok(m)
        })?
    } else {
        // Imported projects keep their original checkout semantics. Only an
        // explicit continuation may copy from a verified delivered workspace.
        let m = digest_tree(&dir, Filter::Delivery)?;
        verify_review(w, review, &m)?;
        m
    };
    Ok(Some(manifest))
}

#[derive(Debug)]
pub(super) struct ReviewChanged;
impl std::fmt::Display for ReviewChanged {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(tr(
            "The files changed after submission. Check them and resubmit for review.",
            "当前文件与提交复核的版本不一致，请核对后重新提交。",
        ))
    }
}
impl std::error::Error for ReviewChanged {}

fn verify_review(w: &Work, review: bool, m: &Manifest) -> Result<()> {
    if review && w.candidate_hash != m.hash {
        return Err(ReviewChanged.into());
    }
    Ok(())
}

pub(super) fn record(t: &mut Team, a: &Attempt, manifest: Manifest) -> Result<()> {
    let w = t.item_mut(
        a.work_id
            .as_deref()
            .context(tr("Missing delivery item.", "缺少交付项"))?,
    )?;
    w.candidate_hash = manifest.hash.clone();
    let goal_id = w.goal_id.clone();
    let evidence = w.evidence.clone();
    let managed = t.managed;
    let g = t.goal_mut(&goal_id)?;
    if g.status != "delivered" {
        return Ok(());
    }
    g.delivery_hash = manifest.hash;
    g.delivery_format = FORMAT;
    g.omitted = manifest.omitted.into_iter().take(32).collect();
    if g.read_only {
        return Ok(());
    }
    // Don't turn a whole imported repository into thousands of attachment
    // buttons. Prefer files explicitly named by the team and cap the UI list.
    let mut names: Vec<_> = manifest
        .files
        .keys()
        .map(|name| {
            let named = evidence.iter().any(|item| item.contains(name)) || g.result.contains(name);
            (!named, name)
        })
        .filter(|(unnamed, _)| managed || !unnamed)
        .collect();
    names.sort_unstable();
    for (_, name) in names.into_iter().take(128) {
        g.artifacts.push(name.clone());
        g.artifact_hashes
            .insert(name.clone(), manifest.files[name].clone());
    }
    Ok(())
}

pub(super) fn inherit(root: &Path, project: &str, base: &Goal, output: &Path) -> Result<()> {
    let versions = version_dir(root, project, &base.id);
    let frozen = versions.join(&base.delivery_hash);
    let from = if !base.delivery_hash.is_empty() && frozen.exists() {
        ensure!(
            frozen.is_dir() && frozen.canonicalize()? == frozen,
            tr("Original delivery path unavailable.", "原版成果路径已失效")
        );
        frozen
    } else {
        // Legacy workspaces have no archived manifest. They are still scoped
        // to the same project and go through the same copy filters.
        workspace_dir(root, project, base)?
    };
    let temp = output.with_file_name(format!(".preparing-{}", new_id()));
    let filter = if base.delivery_format == 0 {
        Filter::Legacy
    } else {
        Filter::Delivery
    };
    workspace::copy_dir(&from, &temp, filter, |prepared| {
        if !base.delivery_hash.is_empty() {
            ensure!(
                digest_tree(prepared, filter)?.hash == base.delivery_hash,
                tr("The original files no longer match the delivery. Restore them or choose the project folder as the starting point.", "上一版内容与交付记录不匹配。请恢复原版或明确选择从项目目录开始。")
            );
        }
        fs::rename(prepared, output)?;
        Ok(())
    })
}
