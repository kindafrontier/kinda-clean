use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OffloadTransport {
    Rclone,
    RsyncSsh,
    LocalArchive,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OffloadProfile {
    pub id: String,
    pub name: String,
    pub transport: OffloadTransport,
    pub destination: String,
    #[serde(default)]
    pub binary_override: Option<String>,
    #[serde(default)]
    pub extra_args: Vec<String>,
    #[serde(default)]
    pub detected: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_paper_companion")]
    pub paper_companion: bool,
    #[serde(default = "default_offload_threshold_bytes")]
    pub offload_threshold_bytes: u64,
    #[serde(default)]
    pub extra_protected_paths: Vec<String>,
    #[serde(default)]
    pub offload_profiles: Vec<OffloadProfile>,
}

fn default_theme() -> String {
    "blue-hour".to_string()
}

fn default_paper_companion() -> bool {
    true
}

fn default_offload_threshold_bytes() -> u64 {
    500 * 1_000_000 // 500 MB
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            paper_companion: default_paper_companion(),
            offload_threshold_bytes: default_offload_threshold_bytes(),
            extra_protected_paths: Vec::new(),
            offload_profiles: Vec::new(),
        }
    }
}

impl AppConfig {
    pub fn config_dir() -> PathBuf {
        dirs::config_dir()
            .unwrap_or_else(|| {
                dirs::home_dir()
                    .unwrap_or_else(|| PathBuf::from("/tmp"))
                    .join(".config")
            })
            .join("kinda-clean")
    }

    pub fn config_path() -> PathBuf {
        Self::config_dir().join("config.toml")
    }

    pub fn load() -> Result<Self> {
        let path = Self::config_path();
        if !path.exists() {
            return Ok(Self::default());
        }
        let raw = std::fs::read_to_string(&path)
            .with_context(|| format!("reading {}", path.display()))?;
        let parsed: Self =
            toml::from_str(&raw).with_context(|| format!("parsing {}", path.display()))?;
        Ok(parsed)
    }

    pub fn save(&self) -> Result<PathBuf> {
        let dir = Self::config_dir();
        std::fs::create_dir_all(&dir)?;
        let path = Self::config_path();
        let raw = toml::to_string_pretty(self)?;
        std::fs::write(&path, raw)?;
        Ok(path)
    }

    pub fn expand_tilde(raw: &str) -> PathBuf {
        if let Some(rest) = raw.strip_prefix("~/") {
            if let Some(home) = dirs::home_dir() {
                return home.join(rest);
            }
        } else if raw == "~" {
            if let Some(home) = dirs::home_dir() {
                return home;
            }
        }
        PathBuf::from(raw)
    }

    pub fn is_under(path: &Path, root: &Path) -> bool {
        path == root || path.starts_with(root)
    }
}
