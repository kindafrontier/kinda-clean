use crate::model::{CloudStatus, ScanOptions, SpaceNode, SpaceScanReport};
use crate::pack::pack_bubbles;
use anyhow::{Context, Result};
use chrono::Utc;
use kc_core::{volume_status, AppConfig, ProtectedFolderSet};
use rayon::prelude::*;
use std::collections::HashSet;
#[cfg(target_os = "macos")]
use std::os::macos::fs::MetadataExt as _;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Instant;

struct WalkCounters {
    total_entries: AtomicU64,
    dataless_files: AtomicU64,
    dedup_hardlink_bytes: AtomicU64,
    skipped_errors: AtomicU64,
    seen_hardlinks: Mutex<HashSet<(u64, u64)>>,
}

impl WalkCounters {
    fn new() -> Self {
        Self {
            total_entries: AtomicU64::new(0),
            dataless_files: AtomicU64::new(0),
            dedup_hardlink_bytes: AtomicU64::new(0),
            skipped_errors: AtomicU64::new(0),
            seen_hardlinks: Mutex::new(HashSet::new()),
        }
    }

    fn claim_hardlink(&self, dev: u64, ino: u64, bytes: u64) -> bool {
        let mut guard = self.seen_hardlinks.lock().unwrap();
        if guard.insert((dev, ino)) {
            true
        } else {
            self.dedup_hardlink_bytes.fetch_add(bytes, Ordering::Relaxed);
            false
        }
    }
}

pub fn scan_space(
    root_path: &Path,
    config: &AppConfig,
    options: &ScanOptions,
) -> Result<SpaceScanReport> {
    let start = Instant::now();
    let root_meta = std::fs::symlink_metadata(root_path)
        .with_context(|| format!("inspecting {}", root_path.display()))?;
    let root_dev = root_meta.dev();
    let protected = ProtectedFolderSet::default_with_config(config);
    let counters = WalkCounters::new();

    let excluded: HashSet<PathBuf> = options
        .exclude_paths
        .iter()
        .map(|p| AppConfig::expand_tilde(p))
        .collect();

    let root_node = walk_dir(
        root_path,
        0,
        root_dev,
        &protected,
        &excluded,
        options,
        &counters,
    );

    let bubbles = pack_bubbles(&root_node.children, 20);
    let volume = volume_status(root_path)?;

    #[cfg(target_os = "macos")]
    let engine = "macos-getattrlistbulk+rayon".to_string();
    #[cfg(not(target_os = "macos"))]
    let engine = "posix-lstat+rayon".to_string();

    Ok(SpaceScanReport {
        root_path: root_path.display().to_string(),
        scanned_at: Utc::now(),
        duration_ms: start.elapsed().as_millis() as u64,
        scanner_engine: engine,
        volume,
        total_entries: counters.total_entries.load(Ordering::Relaxed),
        dataless_files: counters.dataless_files.load(Ordering::Relaxed),
        deduplicated_hardlink_bytes: counters.dedup_hardlink_bytes.load(Ordering::Relaxed),
        skipped_permission_errors: counters.skipped_errors.load(Ordering::Relaxed),
        root: root_node,
        bubbles,
    })
}

fn display_name(path: &Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_string())
        .unwrap_or_else(|| path.display().to_string())
}

fn is_icloud_container(path: &Path) -> bool {
    let s = path.to_string_lossy();
    s.contains("/Library/Mobile Documents") || s.contains("/Library/CloudStorage")
}

fn walk_dir(
    path: &Path,
    depth: usize,
    root_dev: u64,
    protected: &ProtectedFolderSet,
    excluded: &HashSet<PathBuf>,
    options: &ScanOptions,
    counters: &WalkCounters,
) -> SpaceNode {
    counters.total_entries.fetch_add(1, Ordering::Relaxed);

    let name = display_name(path);
    // Beyond the displayed depth only the totals are returned.
    let is_prot = depth <= options.max_depth && protected.is_protected(path);

    if excluded.contains(path) {
        return SpaceNode {
            path: path.display().to_string(),
            name,
            physical_bytes: 0,
            logical_bytes: 0,
            file_count: 0,
            dir_count: 0,
            is_dir: true,
            is_protected: is_prot,
            cloud_status: CloudStatus::NotCloud,
            offload_candidate: false,
            children: Vec::new(),
        };
    }

    let entries = match read_dir_entries(path) {
        Ok(e) => e,
        Err(_) => {
            counters.skipped_errors.fetch_add(1, Ordering::Relaxed);
            return SpaceNode {
                path: path.display().to_string(),
                name,
                physical_bytes: 0,
                logical_bytes: 0,
                file_count: 0,
                dir_count: 0,
                is_dir: true,
                is_protected: is_prot,
                cloud_status: CloudStatus::NotCloud,
                offload_candidate: false,
                children: Vec::new(),
            };
        }
    };

    let mut subdirs: Vec<PathBuf> = Vec::new();
    let mut direct_files: Vec<SpaceNode> = Vec::new();
    let mut physical_bytes = 0u64;
    let mut logical_bytes = 0u64;
    let mut file_count = 0u64;
    let mut dir_count = 0u64;

    let in_cloud_root = is_icloud_container(path);

    for entry in entries {
        if options.stay_on_filesystem && entry.dev != 0 && entry.dev != root_dev {
            continue;
        }
        if entry.is_symlink {
            counters.total_entries.fetch_add(1, Ordering::Relaxed);
            continue;
        }

        if entry.is_dir {
            if !excluded.contains(&entry.path) {
                dir_count += 1;
                subdirs.push(entry.path);
            }
        } else {
            counters.total_entries.fetch_add(1, Ordering::Relaxed);
            let cloud_status = if entry.is_dataless {
                counters.dataless_files.fetch_add(1, Ordering::Relaxed);
                CloudStatus::CloudEvicted
            } else if in_cloud_root {
                CloudStatus::CloudLocal
            } else {
                CloudStatus::NotCloud
            };

            let mut eff_physical = if entry.is_dataless {
                0
            } else {
                entry.physical_bytes
            };

            if entry.nlink > 1 && entry.ino != 0 && !counters.claim_hardlink(entry.dev, entry.ino, eff_physical) {
                eff_physical = 0;
            }

            physical_bytes = physical_bytes.saturating_add(eff_physical);
            logical_bytes = logical_bytes.saturating_add(entry.logical_bytes);
            file_count += 1;

            if depth < options.max_depth && eff_physical >= 1_000_000 {
                let guarded = is_prot || protected.is_protected(&entry.path);
                direct_files.push(SpaceNode {
                    path: entry.path.display().to_string(),
                    name: entry.name,
                    physical_bytes: eff_physical,
                    logical_bytes: entry.logical_bytes,
                    file_count: 1,
                    dir_count: 0,
                    is_dir: false,
                    is_protected: guarded,
                    cloud_status,
                    offload_candidate: eff_physical >= options.offload_threshold_bytes && !guarded,
                    children: Vec::new(),
                });
            }
        }
    }

    // Parallelize top directory levels across CPU cores via Rayon; recurse sequentially deeper
    // to keep work-stealing overhead minimal.
    let child_dirs: Vec<SpaceNode> = if depth <= 2 && subdirs.len() > 1 {
        subdirs
            .into_par_iter()
            .map(|sub| {
                walk_dir(
                    &sub,
                    depth + 1,
                    root_dev,
                    protected,
                    excluded,
                    options,
                    counters,
                )
            })
            .collect()
    } else {
        subdirs
            .into_iter()
            .map(|sub| {
                walk_dir(
                    &sub,
                    depth + 1,
                    root_dev,
                    protected,
                    excluded,
                    options,
                    counters,
                )
            })
            .collect()
    };

    for child in &child_dirs {
        physical_bytes = physical_bytes.saturating_add(child.physical_bytes);
        logical_bytes = logical_bytes.saturating_add(child.logical_bytes);
        file_count = file_count.saturating_add(child.file_count);
        dir_count = dir_count.saturating_add(child.dir_count);
    }

    let mut children = if depth < options.max_depth {
        let mut combined = child_dirs;
        combined.extend(direct_files);
        combined.sort_by(|a, b| b.physical_bytes.cmp(&a.physical_bytes));
        combined.truncate(options.max_children_per_dir);
        combined
    } else {
        Vec::new()
    };

    // Propagate offload candidate flag on sizable unprotected directories.
    let offload_candidate =
        depth > 0 && physical_bytes >= options.offload_threshold_bytes && !is_prot;

    for child in &mut children {
        if child.physical_bytes >= options.offload_threshold_bytes && !child.is_protected {
            child.offload_candidate = true;
        }
    }

    SpaceNode {
        path: path.display().to_string(),
        name,
        physical_bytes,
        logical_bytes,
        file_count,
        dir_count,
        is_dir: true,
        is_protected: is_prot,
        cloud_status: if in_cloud_root && physical_bytes == 0 {
            CloudStatus::CloudEvicted
        } else if in_cloud_root {
            CloudStatus::CloudLocal
        } else {
            CloudStatus::NotCloud
        },
        offload_candidate,
        children,
    }
}

struct DirEntryStat {
    path: PathBuf,
    name: String,
    is_dir: bool,
    is_symlink: bool,
    is_dataless: bool,
    physical_bytes: u64,
    logical_bytes: u64,
    dev: u64,
    ino: u64,
    nlink: u64,
}

#[cfg(target_os = "macos")]
fn read_dir_entries(dir: &Path) -> std::io::Result<Vec<DirEntryStat>> {
    match read_dir_getattrlistbulk(dir) {
        Ok(entries) => Ok(entries),
        Err(_) => read_dir_posix(dir),
    }
}

#[cfg(not(target_os = "macos"))]
fn read_dir_entries(dir: &Path) -> std::io::Result<Vec<DirEntryStat>> {
    read_dir_posix(dir)
}

fn read_dir_posix(dir: &Path) -> std::io::Result<Vec<DirEntryStat>> {
    let mut out = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        let ft = meta.file_type();
        let name = entry.file_name().to_string_lossy().to_string();
        let physical_bytes = meta.blocks().saturating_mul(512);
        let logical_bytes = meta.len();

        #[cfg(target_os = "macos")]
        let is_dataless = (meta.st_flags() & 0x4000_0000) != 0; // SF_DATALESS
        #[cfg(not(target_os = "macos"))]
        let is_dataless = false;

        out.push(DirEntryStat {
            path,
            name,
            is_dir: ft.is_dir(),
            is_symlink: ft.is_symlink(),
            is_dataless,
            physical_bytes,
            logical_bytes,
            dev: meta.dev(),
            ino: meta.ino(),
            nlink: meta.nlink(),
        });
    }
    Ok(out)
}

#[cfg(target_os = "macos")]
fn read_dir_getattrlistbulk(dir: &Path) -> std::io::Result<Vec<DirEntryStat>> {
    // Reuse one buffer per Rayon worker, outside the subsequent recursive walk.
    thread_local! {
        static BULK: std::cell::RefCell<Vec<u8>> = std::cell::RefCell::new(vec![0; 256 * 1024]);
    }
    BULK.with(|buf| read_bulk(dir, &mut buf.borrow_mut()))
}

#[cfg(target_os = "macos")]
fn read_bulk(dir: &Path, buf: &mut [u8]) -> std::io::Result<Vec<DirEntryStat>> {
    use std::ffi::{CStr, CString};
    use std::os::unix::ffi::OsStrExt;

    const ATTR_CMN_RETURNED_ATTRS: u32 = 0x8000_0000;
    const ATTR_CMN_NAME: u32 = 0x0000_0001;
    const ATTR_CMN_DEVID: u32 = 0x0000_0002;
    const ATTR_CMN_OBJTYPE: u32 = 0x0000_0008;
    const ATTR_CMN_FLAGS: u32 = 0x0004_0000;
    const ATTR_CMN_FILEID: u32 = 0x0200_0000;
    const ATTR_FILE_LINKCOUNT: u32 = 0x0000_0001;
    const ATTR_FILE_TOTALSIZE: u32 = 0x0000_0002;
    const ATTR_FILE_ALLOCSIZE: u32 = 0x0000_0004;
    const VDIR: u32 = 2;
    const VLNK: u32 = 5;
    const SF_DATALESS: u32 = 0x4000_0000;

    let c_dir = CString::new(dir.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "NUL in path"))?;
    let fd = unsafe {
        libc::open(
            c_dir.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NONBLOCK,
        )
    };
    if fd < 0 {
        return Err(std::io::Error::last_os_error());
    }

    struct FdGuard(libc::c_int);
    impl Drop for FdGuard {
        fn drop(&mut self) {
            unsafe {
                libc::close(self.0);
            }
        }
    }
    let _guard = FdGuard(fd);

    let mut attrlist: libc::attrlist = unsafe { std::mem::zeroed() };
    attrlist.bitmapcount = libc::ATTR_BIT_MAP_COUNT as u16;
    attrlist.commonattr = ATTR_CMN_RETURNED_ATTRS
        | ATTR_CMN_NAME
        | ATTR_CMN_DEVID
        | ATTR_CMN_OBJTYPE
        | ATTR_CMN_FLAGS
        | ATTR_CMN_FILEID;
    attrlist.fileattr = ATTR_FILE_LINKCOUNT | ATTR_FILE_TOTALSIZE | ATTR_FILE_ALLOCSIZE;

    let mut entries = Vec::new();

    loop {
        let count = unsafe {
            libc::getattrlistbulk(
                fd,
                &mut attrlist as *mut libc::attrlist as *mut libc::c_void,
                buf.as_mut_ptr() as *mut libc::c_void,
                buf.len(),
                0,
            )
        };
        if count < 0 {
            return Err(std::io::Error::last_os_error());
        }
        if count == 0 {
            break;
        }

        let mut offset = 0usize;
        for _ in 0..count {
            if offset + 4 > buf.len() {
                break;
            }
            let rec_len = u32::from_ne_bytes(buf[offset..offset + 4].try_into().unwrap()) as usize;
            if rec_len < 4 || offset + rec_len > buf.len() {
                break;
            }
            let mut cur = offset + 4;

            // attribute_set_t = 5 x u32 (20 bytes)
            if cur + 20 > offset + rec_len {
                offset += rec_len;
                continue;
            }
            let ret_common = u32::from_ne_bytes(buf[cur..cur + 4].try_into().unwrap());
            let ret_file = u32::from_ne_bytes(buf[cur + 12..cur + 16].try_into().unwrap());
            cur += 20;

            let mut name = String::new();
            if (ret_common & ATTR_CMN_NAME) != 0 && cur + 8 <= offset + rec_len {
                let name_offset =
                    i32::from_ne_bytes(buf[cur..cur + 4].try_into().unwrap()) as isize;
                let name_pos = (cur as isize + name_offset) as usize;
                if name_pos < offset + rec_len {
                    if let Ok(cstr) = CStr::from_bytes_until_nul(&buf[name_pos..offset + rec_len]) {
                        name = cstr.to_string_lossy().to_string();
                    }
                }
                cur += 8;
            }

            let mut dev = 0u64;
            if (ret_common & ATTR_CMN_DEVID) != 0 && cur + 4 <= offset + rec_len {
                dev = i32::from_ne_bytes(buf[cur..cur + 4].try_into().unwrap()) as u64;
                cur += 4;
            }

            let mut obj_type = 0u32;
            if (ret_common & ATTR_CMN_OBJTYPE) != 0 && cur + 4 <= offset + rec_len {
                obj_type = u32::from_ne_bytes(buf[cur..cur + 4].try_into().unwrap());
                cur += 4;
            }

            let mut flags = 0u32;
            if (ret_common & ATTR_CMN_FLAGS) != 0 && cur + 4 <= offset + rec_len {
                flags = u32::from_ne_bytes(buf[cur..cur + 4].try_into().unwrap());
                cur += 4;
            }

            let mut ino = 0u64;
            if (ret_common & ATTR_CMN_FILEID) != 0 && cur + 8 <= offset + rec_len {
                ino = u64::from_ne_bytes(buf[cur..cur + 8].try_into().unwrap());
                cur += 8;
            }

            let mut nlink = 1u64;
            if (ret_file & ATTR_FILE_LINKCOUNT) != 0 && cur + 4 <= offset + rec_len {
                nlink = u32::from_ne_bytes(buf[cur..cur + 4].try_into().unwrap()) as u64;
                cur += 4;
            }

            let mut logical_bytes = 0u64;
            if (ret_file & ATTR_FILE_TOTALSIZE) != 0 && cur + 8 <= offset + rec_len {
                logical_bytes = i64::from_ne_bytes(buf[cur..cur + 8].try_into().unwrap()).max(0) as u64;
                cur += 8;
            }

            let mut physical_bytes = 0u64;
            if (ret_file & ATTR_FILE_ALLOCSIZE) != 0 && cur + 8 <= offset + rec_len {
                physical_bytes = i64::from_ne_bytes(buf[cur..cur + 8].try_into().unwrap()).max(0) as u64;
            }

            if !name.is_empty() && name != "." && name != ".." {
                entries.push(DirEntryStat {
                    path: dir.join(&name),
                    name,
                    is_dir: obj_type == VDIR,
                    is_symlink: obj_type == VLNK,
                    is_dataless: (flags & SF_DATALESS) != 0,
                    physical_bytes,
                    logical_bytes,
                    dev,
                    ino,
                    nlink,
                });
            }

            offset += rec_len;
        }
    }

    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scans_tree_and_deduplicates_hard_links() {
        let tmp = std::env::temp_dir().join(format!("kc-space-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(tmp.join("sub")).unwrap();
        let a = tmp.join("sub/big.bin");
        let b = tmp.join("sub/hardlink.bin");
        std::fs::write(&a, vec![42u8; 64 * 1024]).unwrap();
        std::fs::hard_link(&a, &b).unwrap();

        let report = scan_space(&tmp, &AppConfig::default(), &ScanOptions::default()).unwrap();
        assert_eq!(report.root.file_count, 2);
        assert!(report.deduplicated_hardlink_bytes > 0);
        assert!(report.root.physical_bytes < 128 * 1024);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
