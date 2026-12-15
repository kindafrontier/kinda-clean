//! A point-in-time check of three settings. Unknown output stays unknown.
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct Protection {
    filevault: Option<bool>,
    gatekeeper: Option<bool>,
    integrity: Option<bool>,
}

#[cfg(any(target_os = "macos", test))]
fn setting(raw: &str, on: &str, off: &str) -> Option<bool> {
    match raw.trim() {
        s if s == on => Some(true),
        s if s == off => Some(false),
        _ => None,
    }
}

#[cfg(target_os = "macos")]
fn status(path: &str, arg: &str, on: &str, off: &str) -> Option<bool> {
    let out = std::process::Command::new(path)
        .arg(arg)
        .env("LC_ALL", "C")
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    setting(std::str::from_utf8(&out.stdout).ok()?, on, off)
}
#[cfg(not(target_os = "macos"))]
fn status(_: &str, _: &str, _: &str, _: &str) -> Option<bool> {
    None
}

pub fn protection() -> Protection {
    Protection {
        filevault: status(
            "/usr/bin/fdesetup",
            "status",
            "FileVault is On.",
            "FileVault is Off.",
        ),
        gatekeeper: status(
            "/usr/sbin/spctl",
            "--status",
            "assessments enabled",
            "assessments disabled",
        ),
        integrity: status(
            "/usr/bin/csrutil",
            "status",
            "System Integrity Protection status: enabled.",
            "System Integrity Protection status: disabled.",
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn incomplete_or_unrecognized_status_is_not_a_pass() {
        for (input, expected) in [
            ("on\n", Some(true)),
            ("off", Some(false)),
            ("on\nin progress", None),
            ("unknown", None),
            ("", None),
        ] {
            assert_eq!(setting(input, "on", "off"), expected);
        }
    }
}
