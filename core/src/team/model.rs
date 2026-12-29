use super::*;

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub(super) struct Team {
    pub project_id: String,
    // Recomputed from the current project and database paths on load.
    #[serde(default)]
    pub managed: bool,
    // Only new, untitled chat projects opt in. Existing and manually named
    // projects have no marker, even when their name resembles a placeholder.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub placeholder_name: Option<String>,
    #[serde(default)]
    pub source_revision: u64,
    pub seq: u64,
    pub settings: Settings,
    #[serde(default)]
    pub project_brief: String,
    #[serde(default)]
    pub brief_revision: u64,
    pub bots: Vec<Bot>,
    pub messages: Vec<Message>,
    // Older messages per Bot that the desktop can still request.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub archived: std::collections::BTreeMap<String, u64>,
    pub goals: Vec<Goal>,
    pub work: Vec<Work>,
    pub attempts: Vec<Attempt>,
    pub decisions: Vec<Decision>,
    #[serde(default)]
    pub proposals: Vec<Proposal>,
    #[serde(default)]
    pub org_revision: u64,
    #[serde(default)]
    pub schedule_revision: u64,
    pub schedules: Vec<Schedule>,
    #[serde(default)]
    pub calls: Vec<live::Call>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meeting_question: Option<invitations::Question>,
    pub events: Vec<Event>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Settings {
    pub enabled: bool,
    pub default_bot_id: Option<String>,
    pub memory: String,
    pub concurrency: usize,
    pub max_turns: usize,
    pub max_minutes: i64,
    /// Thousands of new tokens per goal. Zero means no limit.
    #[serde(default)]
    pub max_ktokens: u64,
    pub max_rework: usize,
    pub max_depth: usize,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            default_bot_id: None,
            memory: String::new(),
            concurrency: 2,
            max_turns: 20,
            max_minutes: 60,
            max_ktokens: 0,
            max_rework: 2,
            max_depth: 4,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub(super) struct Bot {
    pub id: String,
    // Stable even when the owner changes the display name or job title.
    #[serde(default)]
    pub system_role: Option<String>,
    pub name: String,
    pub role: String,
    pub brief: String,
    pub manager_id: Option<String>,
    pub engine: String,
    pub model: String,
    pub write: bool,
    pub paused: bool,
    pub archived: bool,
    pub memory: String,
    pub revision: u64,
    pub delegates: Vec<String>,
    pub max_turns: usize,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Message {
    pub id: String,
    pub bot_id: String,
    pub goal_id: Option<String>,
    pub role: String,
    pub text: String,
    pub created_at: String,
    pub client_id: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub(super) struct Goal {
    pub id: String,
    pub owner_id: String,
    pub title: String,
    pub objective: String,
    pub status: String,
    pub summary: String,
    pub result: String,
    pub priority: u8,
    pub turns: usize,
    pub version: u64,
    pub created_at: String,
    pub updated_at: String,
    pub workspace: String,
    #[serde(default)]
    pub source_revision: u64,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub base_goal_id: Option<String>,
    #[serde(default)]
    pub artifacts: Vec<String>,
    #[serde(default)]
    pub artifact_hashes: std::collections::BTreeMap<String, String>,
    #[serde(default)]
    pub delivery_hash: String,
    // Which files delivery_hash covers. Zero for deliveries made before the
    // archive kept build output and project dotfiles.
    #[serde(default)]
    pub delivery_format: u8,
    // Hidden, private or linked files that were not delivered.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub omitted: Vec<String>,
    // `omitted` and `artifacts` name a limited number of files.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub omitted_count: usize,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub unlisted: usize,
    pub reviewer_id: Option<String>,
    pub client_id: String,
    // Runs and events of this closed goal are read on request.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub history_archived: bool,
}
fn is_zero(n: &usize) -> bool {
    *n == 0
}
impl Goal {
    pub fn closed(&self) -> bool {
        matches!(self.status.as_str(), "delivered" | "cancelled")
    }
    pub fn active(&self) -> bool {
        matches!(self.status.as_str(), "running" | "queued" | "waiting")
    }
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub(super) struct Work {
    pub id: String,
    pub goal_id: String,
    pub parent_id: Option<String>,
    pub bot_id: String,
    pub reviewer_id: Option<String>,
    pub text: String,
    pub status: String,
    pub result: String,
    // Kept with the submitted version until it is accepted by the reviewer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owner_summary: Option<String>,
    pub evidence: Vec<String>,
    #[serde(default)]
    pub requires_write: bool,
    #[serde(default)]
    pub review_note: String,
    #[serde(default)]
    pub candidate_hash: String,
    #[serde(default)]
    pub candidate_format: u8,
    pub version: u64,
    pub rework: usize,
    pub depends_on: Vec<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub(super) struct Attempt {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub call: Option<live::LiveTurn>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hold_for_attempt_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steer_attempt_id: Option<String>,
    pub id: String,
    pub task_id: Option<String>,
    pub goal_id: Option<String>,
    pub bot_id: String,
    pub work_id: Option<String>,
    pub kind: String,
    pub status: String,
    pub created_at: String,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub error: String,
    // An old failure stays in the timeline but may never be scheduled again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub superseded_at: Option<String>,
    pub usage: Value,
    // Only Core constructs attempts. Reassignments, retries and parent wakeups always get new identities.
    pub instruction: String,
    pub client_id: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub predictions: bool,
    pub work_version: u64,
    pub bot_revision: u64,
    #[serde(default)]
    pub brief_revision: u64,
    #[serde(default)]
    pub org_revision: u64,
    #[serde(default)]
    pub schedule_revision: u64,
    pub engine: String,
    pub write: bool,
    pub return_to: Option<String>,
}
impl Attempt {
    /// Tokens the run read or wrote for the first time. Each step reads the
    /// whole context again from the cache, which would hide the real work.
    pub fn tokens(&self) -> u64 {
        let n = |key: &str| self.usage[key].as_u64().unwrap_or_default();
        // Codex counts cached tokens as input, Claude reports them separately.
        (n("inputTokens") + n("outputTokens")).saturating_sub(n("cachedInputTokens"))
            + n("input_tokens")
            + n("cache_creation_input_tokens")
            + n("output_tokens")
    }
    pub fn report(&self) -> bool {
        self.kind == "dialog" && self.client_id.starts_with("schedule:")
    }

    pub fn live(&self) -> bool {
        matches!(self.status.as_str(), "running" | "queued")
    }
    pub fn stop(&mut self, status: &str, why: &str) {
        self.status = status.into();
        self.error = why.into();
        self.finished_at = Some(now());
    }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Decision {
    pub id: String,
    pub goal_id: String,
    pub bot_id: String,
    pub question: String,
    pub options: Vec<String>,
    pub answer: Option<String>,
    pub status: String,
    pub created_at: String,
    pub attempt_id: String,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub(super) struct Event {
    pub id: String,
    pub goal_id: Option<String>,
    pub bot_id: Option<String>,
    pub kind: String,
    pub text: String,
    pub created_at: String,
}
#[derive(Clone, Debug, Serialize, Deserialize, Default)]
pub(super) struct Schedule {
    pub id: String,
    pub bot_id: String,
    pub text: String,
    pub every_minutes: i64,
    #[serde(default)]
    pub time: Option<String>,
    #[serde(default)]
    pub weekdays: Vec<u8>,
    pub next_at: String,
    pub enabled: bool,
    pub kind: String,
}

/// Every value a status or kind may have. The desktop declares the same words
/// as TypeScript unions, and the contract test compares the two.
pub(super) const WORDS: &[(&str, &[&str])] = &[
    (
        "goal",
        &[
            "queued",
            "running",
            "waiting",
            "paused",
            "failed",
            "cancelled",
            "delivered",
        ],
    ),
    (
        "work",
        &[
            "queued",
            "running",
            "waiting",
            "review",
            "accepted",
            "failed",
            "cancelled",
        ],
    ),
    (
        "attempt",
        &["queued", "running", "done", "failed", "cancelled"],
    ),
    ("attempt_kind", &["dialog", "work", "review", "ask"]),
    ("decision", &["open", "answered", "cancelled"]),
    (
        "proposal",
        &["pending", "applied", "dismissed", "outdated", "superseded"],
    ),
    ("call", &["scheduled", "ringing", "live", "ended", "missed"]),
    ("schedule_kind", &["digest", "report", "goal", "reminder"]),
    ("role", &["user", "bot", "system"]),
];

pub(super) fn bounded(text: &str, max: usize) -> Result<()> {
    ensure!(
        text.chars().count() <= max && !text.contains('\0'),
        localized!(
            "Use at most {max} characters and remove any null characters.",
            "内容不能超过 {max} 字或包含空字符"
        )
    );
    Ok(())
}
pub(super) fn required<'a>(p: &'a Value, k: &str, max: usize) -> Result<&'a str> {
    let v = p[k].as_str().unwrap_or_default().trim();
    ensure!(
        !v.is_empty(),
        localized!("Enter a value for {k}.", "请填写 {k}")
    );
    bounded(v, max)?;
    Ok(v)
}
pub(super) fn option_id(p: &Value, k: &str) -> Result<Option<String>> {
    if p[k].is_null() {
        Ok(None)
    } else {
        Ok(Some(required(p, k, 128)?.to_owned()))
    }
}
pub(super) fn clip(s: &str, n: usize) -> String {
    s.chars().take(n).collect()
}

impl Team {
    /// The first value outside WORDS. A misspelled status would otherwise be
    /// saved and then match nothing.
    #[cfg(any(test, debug_assertions))]
    pub fn unknown_word(&self) -> Option<String> {
        let goals = self.goals.iter().map(|v| ("goal", &v.status));
        goals
            .chain(self.work.iter().map(|v| ("work", &v.status)))
            .chain(self.attempts.iter().map(|v| ("attempt", &v.status)))
            .chain(self.attempts.iter().map(|v| ("attempt_kind", &v.kind)))
            .chain(self.decisions.iter().map(|v| ("decision", &v.status)))
            .chain(self.proposals.iter().map(|v| ("proposal", &v.status)))
            .chain(self.calls.iter().map(|v| ("call", &v.status)))
            .chain(self.schedules.iter().map(|v| ("schedule_kind", &v.kind)))
            .chain(self.messages.iter().map(|v| ("role", &v.role)))
            .find(|(field, value)| {
                !WORDS
                    .iter()
                    .any(|(name, words)| name == field && words.contains(&value.as_str()))
            })
            .map(|(field, value)| format!("{field}: {value}"))
    }
    pub fn bot(&self, id: &str) -> Result<&Bot> {
        self.bots
            .iter()
            .find(|b| b.id == id && !b.archived)
            .context(tr("Bot not found in this project.", "项目中不存在该 Bot"))
    }
    pub fn available(&self, id: &str) -> Result<&Bot> {
        let b = self.bot(id)?;
        ensure!(!b.paused, localized!("{} is paused.", "{} 已暂停", b.name));
        Ok(b)
    }
    pub fn goal(&self, id: &str) -> Result<&Goal> {
        self.goals
            .iter()
            .find(|g| g.id == id)
            .context(tr("Goal not found.", "找不到目标"))
    }
    pub fn goal_mut(&mut self, id: &str) -> Result<&mut Goal> {
        self.goals
            .iter_mut()
            .find(|g| g.id == id)
            .context(tr("Goal not found.", "找不到目标"))
    }
    pub fn item(&self, id: &str) -> Result<&Work> {
        self.work
            .iter()
            .find(|w| w.id == id)
            .context(tr("Work item not found.", "找不到工作项"))
    }
    pub fn item_mut(&mut self, id: &str) -> Result<&mut Work> {
        self.work
            .iter_mut()
            .find(|w| w.id == id)
            .context(tr("Work item not found.", "找不到工作项"))
    }
    pub fn attempt(&self, id: &str) -> Result<&Attempt> {
        self.attempts
            .iter()
            .find(|a| a.id == id)
            .context(tr("Invalid run.", "无效的执行记录"))
    }
    pub fn active_task(&self, task: &str) -> Result<&Attempt> {
        let a = self
            .attempts
            .iter()
            .find(|a| a.task_id.as_deref() == Some(task) && a.status == "running")
            .context(tr("This run has ended.", "该次执行已结束"))?;
        let b = self.available(&a.bot_id)?;
        ensure!(
            self.settings.enabled && b.revision == a.bot_revision,
            tr("Team or member settings changed.", "团队或成员配置已经变更")
        );
        if let Some(wid) = &a.work_id {
            let w = self.item(wid)?;
            ensure!(
                w.version == a.work_version && self.goal(&w.goal_id)?.active(),
                tr(
                    "This version of the task is no longer current.",
                    "该版本的任务已失效"
                )
            );
        }
        Ok(a)
    }
    pub fn push_message(&mut self, b: &str, g: Option<&str>, role: &str, text: &str, client: &str) {
        self.messages.push(Message {
            id: new_id(),
            bot_id: b.into(),
            goal_id: g.map(str::to_owned),
            role: role.into(),
            text: text.into(),
            client_id: client.into(),
            created_at: now(),
        });
    }
    pub fn event(&mut self, g: Option<&str>, b: Option<&str>, kind: &str, text: &str) {
        self.events.push(Event {
            id: new_id(),
            goal_id: g.map(str::to_owned),
            bot_id: b.map(str::to_owned),
            kind: kind.into(),
            text: clip(text, 2000),
            created_at: now(),
        });
    }
    pub fn set_status(&mut self, id: &str, status: &str, summary: &str) -> Result<()> {
        let g = self.goal_mut(id)?;
        g.status = status.into();
        g.summary = clip(summary, 1000);
        g.updated_at = now();
        let version = g.version;
        for proposal in &mut self.proposals {
            if proposal.status == "pending" {
                if let proposal::Draft::Control {
                    target_id,
                    version: expected,
                    op,
                    ..
                } = &proposal.draft
                {
                    if target_id == id
                        && (*expected != version
                            || matches!(status, "delivered" | "cancelled")
                            || (op == "resume") != matches!(status, "paused" | "failed")
                                && matches!(op.as_str(), "resume" | "pause"))
                    {
                        proposal.status = "outdated".into();
                    }
                }
            }
        }
        Ok(())
    }
    pub fn queue(&mut self, mut a: Attempt) {
        a.id = new_id();
        a.task_id = None;
        a.status = "queued".into();
        a.created_at = now();
        a.started_at = None;
        a.finished_at = None;
        a.usage = Value::Null;
        a.error.clear();
        a.superseded_at = None;
        self.attempts.push(a);
    }
    pub fn enqueue(&mut self, w: &Work, kind: &str, task: &str) -> Result<()> {
        let bot_id = if kind == "review" {
            w.reviewer_id
                .as_ref()
                .context(tr("No reviewer selected.", "缺少复核人"))?
        } else {
            &w.bot_id
        };
        self.queue(Attempt {
            goal_id: Some(w.goal_id.clone()),
            work_id: Some(w.id.clone()),
            work_version: w.version,
            kind: kind.into(),
            bot_id: bot_id.clone(),
            instruction: task.into(),
            ..Default::default()
        });
        Ok(())
    }
    pub fn work_for(
        &mut self,
        g: &str,
        actor: &str,
        reviewer_id: Option<String>,
        parent_id: Option<String>,
        text: &str,
        deps: Vec<String>,
    ) -> Result<String> {
        self.available(actor)?;
        if let Some(reviewer) = &reviewer_id {
            ensure!(
                actor != reviewer,
                tr(
                    "Select another Bot to review the work independently.",
                    "独立复核人必须是其他 Bot"
                )
            );
            self.available(reviewer)?;
        }
        let item = Work {
            id: new_id(),
            goal_id: g.into(),
            bot_id: actor.into(),
            reviewer_id,
            parent_id,
            text: text.into(),
            depends_on: deps,
            status: "queued".into(),
            version: 1,
            ..Default::default()
        };
        self.enqueue(&item, "work", "")?;
        let id = item.id.clone();
        self.work.push(item);
        Ok(id)
    }
}
