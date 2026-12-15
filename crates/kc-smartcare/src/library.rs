//! Explicit, local file reviews. Reports never carry deletion authority.
use kc_core::{AppConfig, ProtectedFolderSet, safety::ensure_no_symlink_in_ancestors};
use serde::Serialize;
use sha2::{Digest, Sha256};
#[cfg(target_os = "macos")]
use std::os::macos::fs::MetadataExt as _;
use std::os::unix::fs::MetadataExt;
use std::{collections::BTreeMap, fs, io::Read, path::Path, time::SystemTime};
use walkdir::WalkDir;

#[derive(Debug, Serialize)]
pub struct Entry {
    pub path: String,
    pub bytes: u64,
    pub days: u64,
    pub duplicate: Option<usize>,
    pub installer: bool,
}
#[derive(Debug, Serialize, Default)]
pub struct Inventory {
    pub files: Vec<Entry>,
    pub skipped: usize,
    pub partial: bool,
    pub hashed: u64,
}

fn dataless(m: &fs::Metadata) -> bool {
    #[cfg(target_os = "macos")]
    {
        m.st_flags() & 0x4000_0000 != 0
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = m;
        false
    }
}

fn inspect(path: &Path, meta: &fs::Metadata) -> Option<Entry> {
    let days = SystemTime::now()
        .duration_since(meta.modified().ok()?)
        .unwrap_or_default()
        .as_secs()
        / 86400;
    let installer = matches!(
        path.extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "pkg" | "dmg" | "mpkg"
    );
    Some(Entry {
        path: path.to_str()?.to_owned(),
        bytes: meta.len(),
        days,
        duplicate: None,
        installer,
    })
}

fn hash_local(path: &Path, expected: &fs::Metadata) -> anyhow::Result<[u8; 32]> {
    ensure_no_symlink_in_ancestors(path)?;
    let file = fs::File::open(path)?;
    let unchanged = |meta: &fs::Metadata| {
        meta.is_file()
            && !dataless(meta)
            && meta.nlink() == 1
            && meta.ino() == expected.ino()
            && meta.dev() == expected.dev()
            && meta.len() == expected.len()
            && meta.modified().ok() == expected.modified().ok()
    };
    anyhow::ensure!(unchanged(&file.metadata()?), "File changed");
    let mut hash = Sha256::new();
    let count = std::io::copy(&mut (&file).take(expected.len()), &mut hash)?;
    anyhow::ensure!(
        count == expected.len() && unchanged(&file.metadata()?),
        "File changed"
    );
    Ok(hash.finalize().into())
}

pub fn downloads() -> anyhow::Result<Inventory> {
    let config = AppConfig::load()?;
    review(
        &AppConfig::expand_tilde("~/Downloads"),
        &ProtectedFolderSet::default_with_config(&config),
        8_000_000_000,
    )
}

fn review(
    root: &Path,
    protected: &ProtectedFolderSet,
    mut budget: u64,
) -> anyhow::Result<Inventory> {
    ensure_no_symlink_in_ancestors(root)?;
    fs::read_dir(root)?;
    let mut report = Inventory::default();
    let mut sizes = BTreeMap::<u64, Vec<(Entry, fs::Metadata)>>::new();
    let iter = WalkDir::new(root)
        .follow_links(false)
        .same_file_system(true)
        .into_iter()
        .filter_entry(|e| {
            e.depth() == 0
                || (!e.file_type().is_symlink()
                    && !e.file_name().as_encoded_bytes().starts_with(b".")
                    && !protected.is_protected(e.path())
                    && !(e.file_type().is_dir()
                        && e.path()
                            .extension()
                            .is_some_and(|x| x == "app" || x == "photoslibrary"))
                    && (!e.file_type().is_dir() || e.metadata().is_ok_and(|m| !dataless(&m))))
        });
    for (n, item) in iter.enumerate() {
        if n >= 60_000 {
            report.partial = true;
            break;
        }
        let Ok(item) = item else {
            report.skipped += 1;
            continue;
        };
        if !item.file_type().is_file() {
            continue;
        }
        let Ok(meta) = item.metadata() else {
            report.skipped += 1;
            continue;
        };
        if meta.nlink() > 1 || dataless(&meta) || meta.len() < 1_000_000 {
            continue;
        }
        if let Some(entry) = inspect(item.path(), &meta) {
            sizes.entry(meta.len()).or_default().push((entry, meta));
        }
    }
    let mut group = 0;
    for (size, mut batch) in sizes.into_iter().rev() {
        let mut matches = BTreeMap::<[u8; 32], Vec<usize>>::new();
        if batch.len() > 1 {
            for (i, (file, meta)) in batch.iter().enumerate() {
                if size > budget {
                    report.partial = true;
                    break;
                }
                budget -= size;
                match hash_local(Path::new(&file.path), meta) {
                    Ok(digest) => {
                        matches.entry(digest).or_default().push(i);
                        report.hashed += size;
                    }
                    Err(_) => report.skipped += 1,
                }
            }
        }
        for ids in matches.values().filter(|ids| ids.len() > 1) {
            group += 1;
            for i in ids {
                batch[*i].0.duplicate = Some(group);
            }
        }
        report
            .files
            .extend(batch.into_iter().map(|(e, _)| e).filter(|e| {
                e.duplicate.is_some() || e.installer || e.bytes >= 100_000_000 || e.days >= 90
            }));
    }
    Ok(report)
}

pub fn applications() -> anyhow::Result<Inventory> {
    let mut report = Inventory::default();
    for root in [
        AppConfig::expand_tilde("~/Applications"),
        "/Applications".into(),
    ] {
        if !root.exists() {
            continue;
        }
        ensure_no_symlink_in_ancestors(&root)?;
        for result in fs::read_dir(&root)? {
            let Ok(app) = result else {
                report.skipped += 1;
                continue;
            };
            let path = app.path();
            if !app.file_type().is_ok_and(|t| t.is_dir())
                || !path.extension().is_some_and(|x| x == "app")
            {
                continue;
            }
            let Ok(meta) = app.metadata() else {
                report.skipped += 1;
                continue;
            };
            if dataless(&meta) {
                continue;
            }
            let Some(mut entry) = inspect(&path, &meta) else {
                continue;
            };
            entry.bytes = 0;
            for part in WalkDir::new(&path)
                .follow_links(false)
                .same_file_system(true)
                .into_iter()
                .filter_entry(|e| {
                    !e.file_type().is_symlink()
                        && (!e.file_type().is_dir() || e.metadata().is_ok_and(|m| !dataless(&m)))
                })
            {
                match part.and_then(|e| e.metadata()) {
                    Ok(m) if m.is_file() && !dataless(&m) => entry.bytes += m.blocks() * 512,
                    Err(_) => report.skipped += 1,
                    _ => {}
                }
            }
            report.files.push(entry);
        }
    }
    report.files.sort_by_key(|e| std::cmp::Reverse(e.bytes));
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn groups_matching_content_only_and_respects_budget() {
        let root = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "kc-review-{}-{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap()
        ));
        fs::create_dir(&root).unwrap();
        for (name, byte) in [("a", 1), ("b", 1), ("c", 2), ("d", 3)] {
            fs::write(root.join(name), vec![byte; 1_000_000]).unwrap();
        }
        std::os::unix::fs::symlink(root.join("a"), root.join("link")).unwrap();
        fs::hard_link(root.join("d"), root.join("second")).unwrap();
        let guards = ProtectedFolderSet::default_with_config(&AppConfig::default());
        let result = review(&root, &guards, 4_000_000).unwrap();
        assert_eq!(result.hashed, 3_000_000);
        assert_eq!(result.files.len(), 2);
        assert!(result.files.iter().all(|e| e.duplicate == Some(1)));
        let limited = review(&root, &guards, 100).unwrap();
        assert!(limited.partial && limited.files.is_empty());
        fs::remove_dir_all(root).unwrap();
    }
}
