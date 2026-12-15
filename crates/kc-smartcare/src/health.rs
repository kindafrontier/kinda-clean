//! Local, on-demand diagnostics. Never send process arguments to the UI.
use serde::Serialize;
use std::collections::HashSet;
use std::{path::Path, process::Command};

#[derive(Debug, Serialize)]
pub struct Process {
    pub name: String,
    pub cpu: f64,
    pub memory: u64,
    pub pid: u32,
}
#[derive(Debug, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Pressure {
    Normal,
    Warning,
    Critical,
}

#[derive(Debug, Serialize)]
pub struct Health {
    pub cpu_percent: Option<f64>,
    pub logical_cpus: Option<u32>,
    pub memory_pressure: Option<Pressure>,
    pub processes: Vec<Process>,
    pub memory_bytes: Option<u64>,
    pub swap_bytes: Option<u64>,
    pub agents: Vec<String>,
    pub unreadable: usize,
}

fn parse_processes(text: &str, visible: &HashSet<u32>) -> Vec<Process> {
    let mut rows: Vec<_> = text
        .lines()
        .filter_map(|line| {
            let mut cols = line.split_whitespace();
            let pid = cols.next()?.parse::<u32>().ok()?;
            let cpu = cols.next()?.parse::<f64>().ok()?;
            let memory = cols.next()?.parse::<u64>().ok()?.saturating_mul(1024);
            let name = cols.collect::<Vec<_>>().join(" ");
            if !cpu.is_finite()
                || cpu < 0.0
                || name.is_empty()
                || name.ends_with("/ps")
                || name == "ps"
                || pid == 0
            {
                return None;
            }
            let name = Path::new(&name).file_name()?.to_str()?.to_owned();
            Some(Process {
                name,
                pid,
                cpu,
                memory,
            })
        })
        .collect();
    rows.sort_by(|a, b| b.cpu.total_cmp(&a.cpu));
    let mut ids: HashSet<_> = rows.iter().take(10).map(|r| r.pid).collect();
    rows.sort_by_key(|r| std::cmp::Reverse(r.memory));
    ids.extend(rows.iter().take(10).map(|r| r.pid));
    rows.retain(|r| ids.contains(&r.pid) || visible.contains(&r.pid));
    rows
}
#[cfg(target_os = "macos")]
fn sysctl(key: &str) -> Option<String> {
    let out = Command::new("/usr/sbin/sysctl")
        .args(["-n", key])
        .env("LC_ALL", "C")
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
}
#[cfg(not(target_os = "macos"))]
fn sysctl(_: &str) -> Option<String> {
    None
}
fn used_swap(text: &str) -> Option<u64> {
    let val = text
        .split_once("used")?
        .1
        .split_once('=')?
        .1
        .split_whitespace()
        .next()?;
    let multiplier = match val.as_bytes().last()? {
        b'M' => 1048576.,
        b'G' => 1073741824.,
        b'K' => 1024.,
        _ => return None,
    };
    Some((val[..val.len() - 1].parse::<f64>().ok()? * multiplier) as u64)
}
// kern.memorystatus_vm_pressure_level exports dispatch flags, not raw VM levels.
fn pressure(value: &str) -> Option<Pressure> {
    match value {
        "1" => Some(Pressure::Normal),
        "2" => Some(Pressure::Warning),
        "4" => Some(Pressure::Critical),
        _ => None,
    }
}

#[cfg(any(target_os = "macos", test))]
fn processor_use(before: [u32; 4], after: [u32; 4]) -> Option<f64> {
    let changes: [u64; 4] = std::array::from_fn(|i| u64::from(after[i].wrapping_sub(before[i])));
    let total = changes.iter().sum::<u64>();
    // HOST_CPU_LOAD_INFO is ordered user, system, idle, nice across all CPUs.
    (total != 0).then(|| 100.0 * (total - changes[2]) as f64 / total as f64)
}

#[cfg(target_os = "macos")]
fn ticks() -> Option<[u32; 4]> {
    use libc::{HOST_CPU_LOAD_INFO_COUNT, KERN_SUCCESS, kern_return_t, mach_port_t};
    unsafe extern "C" {
        fn mach_port_deallocate(task: mach_port_t, name: mach_port_t) -> kern_return_t;
    }
    let mut data = [0u32; HOST_CPU_LOAD_INFO_COUNT as usize];
    let mut count = HOST_CPU_LOAD_INFO_COUNT;
    // SAFETY: Four writable Mach integers, with the input count set to capacity.
    // mach_host_self returns a send right. Release it even when the read fails.
    #[allow(deprecated)]
    let result = unsafe {
        let host = libc::mach_host_self();
        let result = libc::host_statistics(
            host,
            libc::HOST_CPU_LOAD_INFO,
            data.as_mut_ptr().cast(),
            &mut count,
        );
        mach_port_deallocate(libc::mach_task_self(), host);
        result
    };
    (result == KERN_SUCCESS && count == HOST_CPU_LOAD_INFO_COUNT).then_some(data)
}

pub fn health() -> anyhow::Result<Health> {
    health_with_apps(&HashSet::new())
}

/// Include regular desktop apps even if helpers fill every top process slot.
/// The CLI and MCP still receive just the bounded process rankings.
pub fn health_with_apps(visible: &HashSet<u32>) -> anyhow::Result<Health> {
    #[cfg(target_os = "macos")]
    let start = ticks().map(|data| (data, std::time::Instant::now()));
    let out = Command::new("/bin/ps")
        .env("LC_ALL", "C")
        .args(["-A", "-o", "pid=,pcpu=,rss=,comm="])
        .output()?;
    anyhow::ensure!(out.status.success(), "Couldn’t read running processes.");
    let processes = parse_processes(&String::from_utf8_lossy(&out.stdout), visible);
    let memory_bytes = sysctl("hw.memsize").and_then(|s| s.parse().ok());
    let swap_bytes = sysctl("vm.swapusage").and_then(|s| used_swap(&s));
    let mut agents = Vec::new();
    let mut unreadable = 0;
    for root in [
        "/Library/LaunchAgents",
        "/Library/LaunchDaemons",
        "~/Library/LaunchAgents",
    ] {
        match std::fs::read_dir(kc_core::AppConfig::expand_tilde(root)) {
            Ok(entries) => {
                for item in entries {
                    let Ok(item) = item else {
                        unreadable += 1;
                        continue;
                    };
                    let path = item.path();
                    if path.extension().is_some_and(|ext| ext == "plist") {
                        agents.push(path.display().to_string());
                    }
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => unreadable += 1,
        }
    }
    agents.sort();
    let logical_cpus = sysctl("hw.logicalcpu")
        .and_then(|s| s.parse().ok())
        .filter(|n| *n > 0);
    #[cfg(target_os = "macos")]
    let cpu_percent = start.and_then(|(before, at)| {
        // This runs on a blocking worker once per check. No resident sampler.
        std::thread::sleep(std::time::Duration::from_millis(650).saturating_sub(at.elapsed()));
        processor_use(before, ticks()?)
    });
    #[cfg(not(target_os = "macos"))]
    let cpu_percent = None;
    let memory_pressure = sysctl("kern.memorystatus_vm_pressure_level")
        .as_deref()
        .and_then(pressure);
    Ok(Health {
        cpu_percent,
        memory_pressure,
        logical_cpus,
        processes,
        memory_bytes,
        swap_bytes,
        agents,
        unreadable,
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn reads_whole_machine_deltas_and_handles_counter_wrap() {
        assert_eq!(processor_use([0; 4], [40, 10, 50, 0]), Some(50.0));
        assert_eq!(processor_use([0; 4], [0, 0, 8, 0]), Some(0.0));
        assert_eq!(processor_use([2; 4], [2; 4]), None);
        assert_eq!(processor_use([u32::MAX, 2, 0, 0], [0, 2, 3, 0]), Some(25.0));
    }

    #[test]
    fn only_known_mac_pressure_flags_are_interpreted() {
        assert!(matches!(pressure("1"), Some(Pressure::Normal)));
        assert!(matches!(pressure("2"), Some(Pressure::Warning)));
        assert!(matches!(pressure("4"), Some(Pressure::Critical)));
        for unknown in ["", "-1", "0", "3", "8", "unavailable"] {
            assert!(pressure(unknown).is_none());
        }
    }

    // Read only aggregate counters, never the process list or personal files.
    #[cfg(target_os = "macos")]
    #[test]
    #[ignore = "requires a live Mac"]
    fn mac_processor_and_memory_counters() {
        let start = ticks().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(650));
        let percent = processor_use(start, ticks().unwrap()).unwrap();
        assert!((0.0..=100.0).contains(&percent));
        assert!(
            sysctl("hw.logicalcpu")
                .and_then(|s| s.parse::<u32>().ok())
                .is_some_and(|n| n > 0)
        );
        assert!(
            sysctl("kern.memorystatus_vm_pressure_level")
                .as_deref()
                .and_then(pressure)
                .is_some()
        );
    }
    #[test]
    fn helpers_cannot_crowd_apps_out_of_the_overview() {
        let input = (1..=22)
            .map(|n| format!("{n} {n} {n} Task {n}\n"))
            .collect::<String>();
        let rows = parse_processes(&input, &HashSet::from([2, 22]));
        assert_eq!(rows.len(), 11);
        assert!(rows.iter().any(|row| row.pid == 2));
        assert!(!rows.iter().any(|row| row.pid == 1));
        assert_eq!(parse_processes(&input, &HashSet::new()).len(), 10);
    }
    #[test]
    fn process_names_preserve_spaces_and_omit_paths() {
        let p = parse_processes(
            " 125 108.1 4100 /Applications/Some App.app/Contents/MacOS/Some App\ninvalid\n 22 0.1 50 /bin/ps",
            &HashSet::new(),
        );
        assert_eq!(p.len(), 1);
        assert_eq!(p[0].name, "Some App");
        assert_eq!(p[0].memory, 4100 * 1024);
        assert_eq!(
            used_swap("total = 3.00M used = 1.50M free = 1.50M"),
            Some(1572864)
        );
    }
}
