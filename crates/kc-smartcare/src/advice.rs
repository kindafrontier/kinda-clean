//! One-way bridge to an installed assistant. Its answer is display text only.
use anyhow::{Context, Result, bail, ensure};
use std::{
    env,
    io::{Read, Write},
    os::unix::fs::PermissionsExt,
    path::PathBuf,
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

const CLIENTS: [&str; 3] = ["t3", "frontier", "codex"];

fn search_dirs() -> Vec<PathBuf> {
    let mut paths = vec![];
    if let Some(home) = dirs::home_dir() {
        for dir in [
            ".local/bin",
            ".t3/bin",
            ".frontier/bin",
            "Library/pnpm",
            ".bun/bin",
            ".volta/bin",
        ] {
            paths.push(home.join(dir));
        }
    }
    paths.extend(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].map(PathBuf::from));
    if let Some(path) = env::var_os("PATH") {
        paths.extend(env::split_paths(&path).filter(|p| p.is_absolute()));
    }
    paths
}

fn installed(client: &str) -> Option<PathBuf> {
    if !CLIENTS.contains(&client) {
        return None;
    }
    search_dirs().into_iter().map(|p| p.join(client)).find(|p| {
        p.metadata()
            .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
    })
}

pub fn available_assistants() -> Vec<&'static str> {
    CLIENTS
        .into_iter()
        .filter(|c| installed(c).is_some())
        .collect()
}

fn configure(cmd: &mut Command, client: &str, project: &str) -> Result<()> {
    match client {
        "t3" | "frontier" => {
            let project = project.trim();
            ensure!(
                !project.is_empty()
                    && !project.starts_with('-')
                    && !project.chars().any(char::is_control),
                "Enter an existing project folder or project ID."
            );
            cmd.args([
                "thread",
                "start",
                "--title",
                "Explain my Smart Care scan",
                "--wait",
                "--json",
                project,
                "-",
            ]);
        }
        "codex" => {
            cmd.args([
                "exec",
                "--ephemeral",
                "--sandbox",
                "read-only",
                "--ignore-user-config",
                "--skip-git-repo-check",
                "--color",
                "never",
                "-",
            ]);
        }
        _ => bail!("Choose an installed assistant."),
    }
    Ok(())
}

pub fn ask_assistant(client: &str, project: &str, prompt: &str) -> Result<String> {
    let bin = installed(client)
        .context("CLI unavailable. Check the installation or copy the question instead.")?;
    let mut cmd = Command::new(bin);
    cmd.env("PATH", env::join_paths(search_dirs())?)
        .current_dir("/");
    configure(&mut cmd, client, project)?;
    run(&mut cmd, client, prompt, Duration::from_secs(120))
}

fn run(cmd: &mut Command, client: &str, prompt: &str, timeout: Duration) -> Result<String> {
    ensure!(
        !prompt.trim().is_empty() && prompt.len() <= 16384,
        "Shorten the question and try again."
    );
    let mut child = cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .context("Couldn’t start the CLI. Check its installation.")?;
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let input = prompt.as_bytes().to_vec();
    // A CLI can hang before accepting input, or leave a pipe open in a descendant.
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let _ = stdin.write_all(&input);
        drop(stdin);
        let mut buf = String::new();
        let result = stdout.take(65537).read_to_string(&mut buf).map(|_| buf);
        let _ = tx.send(result);
    });
    let deadline = Instant::now() + timeout;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            bail!(
                "No reply in time. Check the CLI before retrying. A project thread may still be running."
            );
        }
        thread::sleep(Duration::from_millis(50));
    };
    if !status.success() {
        if client != "codex" && status.code() == Some(2) {
            bail!("Your assistant needs input. Continue in the project thread.");
        }
        if client == "codex" {
            bail!("Codex couldn’t answer. Check your CLI version and sign-in.");
        }
        bail!("Check that the app is running, the project exists and its model is signed in.");
    }
    let raw = rx
        .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        .context("The CLI didn’t finish sending its answer.")??;
    ensure!(
        raw.len() <= 65536,
        "Reply too long. Ask a narrower question."
    );
    let answer = if client == "codex" {
        raw
    } else {
        let json: serde_json::Value = serde_json::from_str(&raw)
            .context("Unexpected reply format. Check the project thread.")?;
        ensure!(
            json["status"] == "completed",
            "Check the project thread for details."
        );
        json["reply"].as_str().unwrap_or_default().to_owned()
    };
    ensure!(
        !answer.trim().is_empty(),
        "No answer returned. Check the CLI."
    );
    Ok(answer.trim().to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_known_clients_and_positional_projects() {
        assert!(installed("/bin/sh").is_none());
        for client in ["frontier", "t3"] {
            let mut cmd = Command::new(client);
            assert!(configure(&mut cmd, client, " --worktree").is_err());
            configure(&mut cmd, client, "~/Project Name").unwrap();
            assert!(cmd.get_args().any(|a| a == "~/Project Name"));
            assert_eq!(cmd.get_args().last().unwrap(), "-");
        }
        let mut cmd = Command::new("codex");
        configure(&mut cmd, "codex", "").unwrap();
        assert!(cmd.get_args().any(|v| v == "read-only"));
    }

    #[test]
    fn answer_is_text_and_data_goes_over_stdin() {
        let question = r#"$(echo private) & "test""#;
        assert_eq!(
            run(
                &mut Command::new("/bin/cat"),
                "codex",
                question,
                Duration::from_secs(2)
            )
            .unwrap(),
            question
        );
        let json = r#"{"status":"completed","reply":"Keep the logs.","threadId":"private"}"#;
        assert_eq!(
            run(
                &mut Command::new("/bin/cat"),
                "t3",
                json,
                Duration::from_secs(2)
            )
            .unwrap(),
            "Keep the logs."
        );
        assert!(
            run(
                &mut Command::new("/bin/cat"),
                "frontier",
                "{}",
                Duration::from_secs(2)
            )
            .is_err()
        );
    }

    #[test]
    fn hung_client_times_out() {
        assert!(
            run(
                Command::new("/bin/sleep").arg("5"),
                "codex",
                "hi",
                Duration::from_millis(80)
            )
            .unwrap_err()
            .to_string()
            .contains("in time")
        );
    }
}
