use crate::profiles::detect_environment_integrations;
use anyhow::{Context, Result, anyhow};
use chrono::{DateTime, Utc};
use kc_core::{
    AppConfig, AuditEntry, OffloadProfile, OffloadTransport, PlanManager, ProtectedFolderSet,
    safe_remove_path, validate_removable_path,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Read;
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::Path;
use std::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OffloadRequest {
    pub source_path: String,
    pub profile_id: String,
    pub dry_run: bool,
    pub reclaim_local: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OffloadReceipt {
    pub executed_at: DateTime<Utc>,
    pub source_path: String,
    pub profile_id: String,
    pub destination: String,
    pub dry_run: bool,
    pub bytes: u64,
    pub file_count: u64,
    pub manifest_sha256: Option<String>,
    pub audit_error: Option<String>,
    pub command_preview: String,
    pub verified: bool,
    pub local_reclaimed: bool,
}

pub fn offload_path(
    req: &OffloadRequest,
    config: &AppConfig,
    manager: &PlanManager,
) -> Result<OffloadReceipt> {
    anyhow::ensure!(
        !req.source_path.trim().is_empty(),
        "Choose a file or folder."
    );
    let source = std::path::absolute(AppConfig::expand_tilde(&req.source_path))?;
    kc_core::safety::ensure_no_symlink_in_ancestors(&source)?;
    let source_info = local_entry(&source)?;
    let source = fs::canonicalize(&source)?;
    anyhow::ensure!(
        source.file_name().is_some(),
        "Choose a folder inside the drive."
    );

    let integrations = detect_environment_integrations(config);
    let profile: OffloadProfile = integrations
        .profiles
        .into_iter()
        .find(|p| p.id == req.profile_id)
        .ok_or_else(|| anyhow!("offload profile '{}' not found", req.profile_id))?;

    let reclaim = if req.reclaim_local {
        anyhow::ensure!(
            profile.transport == OffloadTransport::LocalArchive,
            "Remote transfers keep the original. Check your backup at the destination."
        );
        let protected = ProtectedFolderSet::default_with_config(config);
        let fingerprint = validate_removable_path(&source, &protected)?;
        Some((protected, fingerprint))
    } else {
        None
    };

    anyhow::ensure!(
        !profile.destination.trim().is_empty(),
        "Choose a backup destination."
    );
    let leaf_name = source
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| anyhow!("Choose a file or folder with a UTF-8 name."))?;
    let stamp = Utc::now().format("%Y%m%d");
    let dest_target = format!(
        "{}/{}-{}",
        profile.destination.trim_end_matches('/'),
        stamp,
        leaf_name
    );

    let dest_target = if profile.transport == OffloadTransport::LocalArchive {
        let dest = std::path::absolute(AppConfig::expand_tilde(&dest_target))?;
        check_destination(&source, &dest)?;
        dest.into_os_string()
            .into_string()
            .map_err(|_| anyhow!("Choose a destination with a UTF-8 name."))?
    } else {
        dest_target
    };
    let (bin, args) = build_transfer_command(&profile, &source, &dest_target);
    let command_preview = format!("{bin} {}", args.join(" "));

    if req.dry_run {
        let (bytes, file_count, _) = inspect_tree(&source, false)?;
        return Ok(OffloadReceipt {
            executed_at: Utc::now(),
            source_path: source.display().to_string(),
            profile_id: profile.id,
            destination: dest_target,
            dry_run: true,
            bytes,
            file_count,
            manifest_sha256: None,
            audit_error: None,
            command_preview,
            verified: false,
            local_reclaimed: false,
        });
    }

    let (bytes, file_count, manifest_sha256) = compute_manifest_digest(&source)?;
    let current = local_entry(&source)?;
    anyhow::ensure!(
        (source_info.dev(), source_info.ino()) == (current.dev(), current.ino()),
        "Source changed. Preview again."
    );
    if profile.transport == OffloadTransport::LocalArchive {
        let dest_path = Path::new(&dest_target);
        if let Some(parent) = dest_path.parent() {
            fs::create_dir_all(parent)?;
        }
        check_destination(&source, dest_path)?;
    }

    let output = Command::new(&bin)
        .args(&args)
        .output()
        .with_context(|| format!("launching offload command: {bin}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(anyhow!(
            "offload transfer failed (exit {:?}): {}",
            output.status.code(),
            stderr.trim()
        ));
    }

    // A successful transfer alone cannot attest to the destination's contents.
    let verified = profile.transport == OffloadTransport::LocalArchive;
    if verified {
        let (_, _, dest_sha) = compute_manifest_digest(Path::new(&dest_target))?;
        anyhow::ensure!(
            dest_sha == manifest_sha256,
            "Archive checksum mismatch. Original kept."
        );
    }

    let mut local_reclaimed = false;
    if let Some((protected, fp)) = reclaim {
        anyhow::ensure!(
            compute_manifest_digest(&source)?.2 == manifest_sha256,
            "Source changed during backup. Original kept."
        );
        safe_remove_path(&source, &protected, Some(&fp), true)
            .map_err(|e| anyhow!("moving verified source to Trash failed: {e}"))?;
        local_reclaimed = true;
    }

    let mut receipt = OffloadReceipt {
        executed_at: Utc::now(),
        source_path: source.display().to_string(),
        profile_id: profile.id.clone(),
        destination: dest_target.clone(),
        dry_run: false,
        bytes,
        file_count,
        manifest_sha256: Some(manifest_sha256.clone()),
        audit_error: None,
        command_preview,
        verified,
        local_reclaimed,
    };

    receipt.audit_error = manager
        .append_audit(AuditEntry {
            timestamp: receipt.executed_at,
            action: if local_reclaimed {
                "offload_and_reclaim".into()
            } else if verified {
                "offload_verified".into()
            } else {
                "offload_transferred".into()
            },
            selection_version: None,
            bytes,
            item_count: file_count as usize,
            detail: format!(
                "{} -> {} (sha256:{})",
                receipt.source_path,
                dest_target,
                &manifest_sha256[..12]
            ),
        })
        .err()
        .map(|e| e.to_string());

    Ok(receipt)
}

fn build_transfer_command(
    profile: &OffloadProfile,
    source: &Path,
    dest_target: &str,
) -> (String, Vec<String>) {
    match profile.transport {
        OffloadTransport::Rclone => {
            let bin = profile
                .binary_override
                .clone()
                .unwrap_or_else(|| "rclone".to_string());
            let mut args = vec!["copy".to_string()];
            args.extend(profile.extra_args.clone());
            args.push("--".into());
            args.push(source.display().to_string());
            args.push(dest_target.to_string());
            (bin, args)
        }
        OffloadTransport::RsyncSsh => {
            let bin = profile
                .binary_override
                .clone()
                .unwrap_or_else(|| "rsync".to_string());
            let mut args = vec!["-a".to_string(), "--checksum".to_string()];
            args.extend(profile.extra_args.clone());
            args.push("--".into());
            args.push(source.display().to_string());
            args.push(dest_target.to_string());
            (bin, args)
        }
        OffloadTransport::LocalArchive => {
            let bin = "cp".to_string();
            let args = vec![
                "-R".to_string(),
                "-n".to_string(),
                "--".to_string(),
                source.display().to_string(),
                dest_target.to_string(),
            ];
            (bin, args)
        }
    }
}

fn check_destination(source: &Path, destination: &Path) -> Result<()> {
    anyhow::ensure!(
        fs::symlink_metadata(destination).is_err_and(|e| e.kind() == std::io::ErrorKind::NotFound),
        "Backup destination exists or is inaccessible. Choose another destination."
    );
    anyhow::ensure!(
        !destination
            .components()
            .any(|c| c == std::path::Component::ParentDir),
        "Choose a destination without parent-directory shortcuts."
    );
    for ancestor in destination.ancestors().skip(1) {
        match fs::canonicalize(ancestor) {
            Ok(existing) => {
                anyhow::ensure!(
                    !existing.starts_with(source),
                    "Choose a destination outside the folder you’re backing up."
                );
                #[cfg(target_os = "macos")]
                if ancestor == Path::new("/Volumes") {
                    anyhow::bail!("Connect the backup drive and try again.");
                }
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}

// Read the flags before descending into a directory or opening a file. A
// partial backup of a cloud-only folder must never qualify for local removal.
fn local_entry(path: &Path) -> Result<fs::Metadata> {
    let meta =
        fs::symlink_metadata(path).with_context(|| format!("Can’t read {}", path.display()))?;
    anyhow::ensure!(
        meta.is_file() || meta.is_dir(),
        "Cannot verify a link or special file at {}",
        path.display()
    );
    #[cfg(target_os = "macos")]
    {
        use std::os::macos::fs::MetadataExt;
        const SF_DATALESS: u32 = 0x4000_0000;
        anyhow::ensure!(
            meta.st_flags() & SF_DATALESS == 0,
            "Download {} in Finder before backing it up.",
            path.display()
        );
    }
    Ok(meta)
}

// Preview only needs counts and logical sizes. Real transfers hash the
// path, entry type and contents, including empty folders, in stable order.
fn inspect_tree(path: &Path, hash: bool) -> Result<(u64, u64, Option<String>)> {
    let mut todo = vec![path.to_owned()];
    let mut manifest = Sha256::new();
    let mut bytes = 0u64;
    let mut files = 0u64;
    let mut buf = if hash {
        vec![0u8; 128 * 1024]
    } else {
        Vec::new()
    };
    while let Some(item) = todo.pop() {
        let meta = local_entry(&item)?;
        if hash {
            manifest.update([u8::from(meta.is_dir())]);
            manifest.update(item.strip_prefix(path)?.as_os_str().as_encoded_bytes());
            manifest.update([0]);
        }
        if meta.is_dir() {
            let mut children = fs::read_dir(&item)?
                .map(|entry| entry.map(|e| e.path()))
                .collect::<std::io::Result<Vec<_>>>()?;
            if hash {
                children.sort_unstable_by(|a, b| b.cmp(a));
            }
            todo.extend(children);
            continue;
        }
        files += 1;
        bytes = bytes.saturating_add(meta.len());
        if !hash {
            continue;
        }
        let mut file = File::options()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(&item)?;
        let opened = file.metadata()?;
        anyhow::ensure!(
            opened.is_file() && (opened.dev(), opened.ino()) == (meta.dev(), meta.ino()),
            "File changed during backup. Original kept."
        );
        let mut digest = Sha256::new();
        let mut size = 0u64;
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            size += n as u64;
            digest.update(&buf[..n]);
        }
        anyhow::ensure!(
            size == meta.len(),
            "File changed during backup. Original kept."
        );
        manifest.update(digest.finalize());
    }
    let digest = hash.then(|| format!("{:x}", manifest.finalize()));
    Ok((bytes, files, digest))
}

pub fn compute_manifest_digest(path: &Path) -> Result<(u64, u64, String)> {
    let (bytes, files, digest) = inspect_tree(path, true)?;
    Ok((bytes, files, digest.expect("hash enabled")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn offloads_and_verifies_local_archive_with_checksum() {
        let tmp = std::env::temp_dir().join(format!("kc-offload-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let src = tmp.join("render-export");
        let dest_root = tmp.join("backup-drive");
        std::fs::create_dir_all(&src).unwrap();
        std::fs::create_dir_all(&dest_root).unwrap();
        std::fs::write(src.join("clip.mp4"), vec![7u8; 4096]).unwrap();

        let config = AppConfig {
            offload_profiles: vec![OffloadProfile {
                id: "local-test".into(),
                name: "Test Drive".into(),
                transport: OffloadTransport::LocalArchive,
                destination: dest_root.display().to_string(),
                binary_override: None,
                extra_args: vec![],
                detected: false,
            }],
            ..Default::default()
        };

        let manager = PlanManager::new(tmp.join("state"));
        let preview = OffloadRequest {
            source_path: src.display().to_string(),
            profile_id: "local-test".into(),
            dry_run: true,
            reclaim_local: false,
        };
        let before = offload_path(&preview, &config, &manager).unwrap();
        assert_eq!((before.bytes, before.file_count), (4096, 1));
        assert!(before.manifest_sha256.is_none());
        assert!(!Path::new(&before.destination).exists());
        assert_eq!(fs::read_dir(&dest_root).unwrap().count(), 0);
        assert!(!tmp.join("state").exists());
        let mut nested = config.clone();
        nested.offload_profiles[0].destination = src.join("backup").display().to_string();
        assert!(offload_path(&preview, &nested, &manager).is_err());
        assert!(!src.join("backup").exists());
        std::os::unix::fs::symlink(&src, tmp.join("alias")).unwrap();
        nested.offload_profiles[0].destination = tmp.join("alias/subfolder").display().to_string();
        assert!(offload_path(&preview, &nested, &manager).is_err());
        assert!(compute_manifest_digest(&tmp.join("alias")).is_err());
        for transport in [
            OffloadTransport::LocalArchive,
            OffloadTransport::Rclone,
            OffloadTransport::RsyncSsh,
        ] {
            let mut profile = config.offload_profiles[0].clone();
            profile.transport = transport;
            let (_, args) = build_transfer_command(&profile, Path::new("-file"), "-destination");
            assert_eq!(&args[args.len() - 3..], &["--", "-file", "-destination"]);
        }
        let receipt = offload_path(
            &OffloadRequest {
                source_path: src.display().to_string(),
                profile_id: "local-test".into(),
                dry_run: false,
                reclaim_local: false,
            },
            &config,
            &manager,
        )
        .unwrap();

        assert!(receipt.verified);
        assert!(receipt.audit_error.is_none());
        assert_eq!(
            receipt.manifest_sha256,
            Some(compute_manifest_digest(&src).unwrap().2)
        );
        assert_eq!(receipt.bytes, 4096);
        assert!(Path::new(&receipt.destination).exists());
        let mut remote = config.clone();
        remote.offload_profiles[0].transport = OffloadTransport::Rclone;
        remote.offload_profiles[0].binary_override = Some("/usr/bin/true".into());
        let mut req = OffloadRequest {
            source_path: src.display().to_string(),
            profile_id: "local-test".into(),
            dry_run: false,
            reclaim_local: false,
        };
        assert!(!offload_path(&req, &remote, &manager).unwrap().verified);
        let broken_audit = PlanManager::new(src.join("clip.mp4"));
        assert!(
            offload_path(&req, &remote, &broken_audit)
                .unwrap()
                .audit_error
                .is_some()
        );
        assert!(offload_path(&req, &config, &manager).is_err());
        req.reclaim_local = true;
        assert!(offload_path(&req, &remote, &manager).is_err());
        assert!(src.exists());
        std::os::unix::fs::symlink(src.join("clip.mp4"), src.join("link")).unwrap();
        assert!(compute_manifest_digest(&src).is_err());
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
