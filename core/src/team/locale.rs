use std::sync::{
    atomic::{AtomicBool, Ordering},
    LazyLock,
};

// The desktop owns the preference. Updating it must not change the process
// environment of running workers or rewrite any saved project content.
static ENGLISH: LazyLock<AtomicBool> =
    LazyLock::new(|| AtomicBool::new(std::env::var("OPENYAK_LANGUAGE").as_deref() == Ok("en")));

pub(super) fn set_language(language: &str) -> anyhow::Result<()> {
    anyhow::ensure!(matches!(language, "en" | "zh-CN"), "Unsupported language");
    ENGLISH.store(language == "en", Ordering::Relaxed);
    Ok(())
}

pub(super) fn english() -> bool {
    ENGLISH.load(Ordering::Relaxed)
}

pub(super) fn tr<'a>(en: &'a str, zh: &'a str) -> &'a str {
    if english() {
        en
    } else {
        zh
    }
}

#[cfg(test)]
mod tests {
    use super::super::*;

    // Run this module with OPENYAK_LANGUAGE=en as well as the Core default.
    // Tests never change process-wide environment variables in parallel.
    #[test]
    fn desktop_language_applies_to_new_content_only() {
        let en = std::env::var("OPENYAK_LANGUAGE").as_deref() == Ok("en");
        let engines = ["codex".into()];
        let mut team = Team::default();
        assert!(team.bootstrap("Morning restock", &engines).unwrap());
        let names: Vec<_> = team.bots.iter().map(|b| b.name.as_str()).collect();
        assert_eq!(
            names,
            if en {
                ["Maya", "Alex"]
            } else {
                ["林岚", "程悦"]
            }
        );
        assert!(team.messages[0].text.contains("Morning restock"));
        assert!(team.messages[0].text.contains(names[1]));

        let mut dialog = Attempt {
            kind: "dialog".into(),
            instruction: "What changed?".into(),
            engine: "codex".into(),
            predictions: true,
            ..Default::default()
        };
        for bot in &team.bots {
            dialog.bot_id = bot.id.clone();
            let prompt = team.prompt(&dialog, "Morning restock").unwrap();
            assert!(prompt.contains("team_propose") && prompt.contains("next_prompt"));
            assert_eq!(prompt.contains("你是 OpenYak"), !en);
            assert_eq!(prompt.contains("an OpenYak project team"), en);
        }
        dialog.client_id = "schedule:test".into();
        let report = team.prompt(&dialog, "Morning restock").unwrap();
        assert!(!report.contains("team_propose"));
        assert!(report.contains(if en {
            "recurring report"
        } else {
            "定期汇报"
        }));
        team.notify_secretary("goal", secretary::Notice::Decision("Add another shop?"));
        let update = &team.messages.last().unwrap().text;
        assert!(update.contains("Add another shop?"));
        assert!(update.contains(if en {
            "your decision"
        } else {
            "团队在等你决定"
        }));
        let hint = secretary::failure_hint("read-only /private-data");
        assert!(!hint.contains("/private-data"));
        assert!(hint.contains(if en { "save files" } else { "保存文件" }));

        team.bots[0].name = "Custom lead".into();
        let original = serde_json::to_value(&team).unwrap();
        assert!(!team.bootstrap("Morning restock", &engines).unwrap());
        assert_eq!(serde_json::to_value(&team).unwrap(), original);
    }
}
