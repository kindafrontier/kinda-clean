use anyhow::{Context, Result};
use kc_core::{AppConfig, RemovalMode};
use serde::{Deserialize, Serialize};

const DEFAULT_RULES_TOML: &str = include_str!("../../../rules/default-rules.toml");

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum RuleCategory {
    SystemJunk,
    DevJunk,
    AgentHygiene,
    LocalModels,
    TrashBins,
}

impl RuleCategory {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::SystemJunk => "system_junk",
            Self::DevJunk => "dev_junk",
            Self::AgentHygiene => "agent_hygiene",
            Self::LocalModels => "local_models",
            Self::TrashBins => "trash_bins",
        }
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            Self::SystemJunk => "System Junk",
            Self::DevJunk => "Xcode & Dev Caches",
            Self::AgentHygiene => "Agent & Frontier Hygiene",
            Self::LocalModels => "Local AI Models",
            Self::TrashBins => "Trash Bins",
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SafetyTier {
    Safe,
    Review,
    Confirm,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleDefinition {
    pub id: String,
    pub name: String,
    pub category: RuleCategory,
    pub safety: SafetyTier,
    #[serde(default)]
    pub auto_select: bool,
    #[serde(default)]
    pub description: String,
    pub paths: Vec<String>,
    #[serde(default)]
    pub exclude_globs: Vec<String>,
    #[serde(default)]
    pub require_app_closed: Vec<String>,
    #[serde(default = "default_delete_mode")]
    pub delete_mode: RemovalMode,
}

fn default_delete_mode() -> RemovalMode {
    RemovalMode::Trash
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RulePack {
    pub version: u32,
    pub rules: Vec<RuleDefinition>,
}

pub fn load_rule_pack() -> Result<RulePack> {
    let mut pack: RulePack =
        toml::from_str(DEFAULT_RULES_TOML).context("parsing embedded default-rules.toml")?;

    let user_rules_path = AppConfig::config_dir().join("rules.toml");
    if user_rules_path.exists() {
        let raw = std::fs::read_to_string(&user_rules_path)
            .with_context(|| format!("reading {}", user_rules_path.display()))?;
        let user_pack: RulePack = toml::from_str(&raw)
            .with_context(|| format!("parsing {}", user_rules_path.display()))?;
        for rule in user_pack.rules {
            if let Some(existing) = pack.rules.iter_mut().find(|r| r.id == rule.id) {
                *existing = rule;
            } else {
                pack.rules.push(rule);
            }
        }
    }

    Ok(pack)
}

pub fn glob_matches(pattern: &str, text: &str) -> bool {
    if pattern == "*" {
        return true;
    }
    if text.is_ascii() && pattern.is_ascii() {
        if let Some(word) = pattern.strip_prefix('*').and_then(|p| p.strip_suffix('*')) {
            if word.is_empty() {
                return true;
            }
            if !word.contains(['*', '?']) {
                return text
                    .as_bytes()
                    .windows(word.len())
                    .any(|part| part.eq_ignore_ascii_case(word.as_bytes()));
            }
        }
    }
    let p: Vec<char> = pattern.to_lowercase().chars().collect();
    let t: Vec<char> = text.to_lowercase().chars().collect();
    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_idx: Option<usize> = None;
    let mut match_idx = 0usize;

    while ti < t.len() {
        if pi < p.len() && (p[pi] == '?' || p[pi] == t[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p.len() && p[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }

    while pi < p.len() && p[pi] == '*' {
        pi += 1;
    }

    pi == p.len()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn loads_embedded_rule_pack() {
        let pack = load_rule_pack().unwrap();
        assert!(pack.rules.len() >= 10);
        assert!(pack.rules.iter().any(|r| r.id == "agent.frontier_t3_caches"));
        assert!(pack.rules.iter().any(|r| r.id == "ai.local_models" && !r.auto_select));
    }

    #[test]
    fn matches_simple_globs() {
        assert!(glob_matches("*com.apple.*", "com.apple.Safari"));
        assert!(glob_matches("*ShipIt*", "com.electron.ShipIt"));
        assert!(!glob_matches("*Frontier*", "com.spotify.client"));
    }
}
