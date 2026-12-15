# Using kinda clean.

[Back to the project](../README.md)

![The home screen with sample storage figures.](images/home.webp)

## Smart Care

![The Smart Care scan with sample results.](images/smart-care.webp)

Choose **Scan my Mac**. Simple shows the cleanup estimate on the left and five checks below the horizon. Each check updates as it finishes. Switch to **Advanced** for file paths, detailed explanations, manual selections and the project space calculator.

- **Cleanup** counts rebuildable caches and downloads eligible for Trash.
- **Protection** reads FileVault, Gatekeeper and System Integrity Protection. Unknown or incomplete responses stay unknown. These are settings checks only. There is no malware scan.
- **Performance** checks processor use and memory. Expand **Quit apps** during review to see apps using at least 20% of one core or 500 MB of resident memory. You choose which apps to quit. Finder and kinda clean stay open.
- **Applications** measures installed app bundles.
- **Clutter** checks Downloads locally for duplicate contents and large, old or installer files. macOS may ask for access.

Choose **Clean Up…** to review the suggested groups. Expand one to see individual files and what an app might need to download again. This review excludes logs, items blocked by an open app and permanent deletions. You can also select apps to quit. Save your work first. The app checks each process’s identity again and requests a normal quit. An app can decline.

Press **Clean Up** to move the selected items to Trash. The desktop app uses macOS FileManager directly. Progress counts completed file operations, including skipped items. You’ll see any errors on the results screen.

- **Undo cleanup** restores the moves recorded for this run. Use it before leaving the results screen. It skips paths that have changed or already contain new files. If macOS withholds a destination or blocks access, check Trash in Finder.
- **Free space…** opens a separate review when the entire cleanup can be matched to its Trash destinations. Confirm permanent deletion only if you no longer need those items. Other Trash contents stay put.
- **Done** leaves the files in Trash, where they still use disk space. The amount cleaned is an estimate of the files moved. Actual free space depends on shared blocks, snapshots and whether apps rebuild their caches.

## Ask your agent

**Ask your agent** opens a local guide beside the landscape. Ask what to keep or how much space you could recover. From the cleanup review, the guide follows your selection. Go back to continue where you left off. No agent receives anything until you send a question.

Choose **Preview** to see the message or copy it for a different assistant. The generated summary includes group names, counts, sizes, availability, removal warnings and the four other checks’ summary results. It excludes individual paths, filenames and contents. Your question is shared as written.

- T3 Code and Frontier use an existing project folder or ID. Each Send starts a new thread using the project's model and permissions. Choose a trusted project. The prompt asks for advice only. Project permissions still apply and the provider may retain the conversation.
- Codex CLI runs an ephemeral read-only session with user configuration disabled. Use an installed version supporting those options.
- Replies appear as plain text and cannot change the selection in kinda clean. A follow-up includes your previous question and up to 1,200 characters of the reply for the same scan, selection, provider and project. **Start over** clears that conversation in the app. A new scan clears all conversations in the app.

Use **Plan space for a project** to enter a free-space goal in GB. It uses the last scan and assumes every rebuildable item could be cleared. Actual savings can vary with shared storage and caches that grow again.

![The local guide explains what to keep using sample data.](images/agent.webp)

## Performance and sound

Open **Performance** for a quick check. If your Mac is busy, choose **Show** to switch to an app. You can let a task finish, pause it, or save your work and quit the app yourself. Choose **Check again** to see what changed.

![Performance shows processor use and memory with sample apps.](images/performance.webp)

- **Overview** measures processor use across the Mac for about two thirds of a second. At 80% or above, it suggests checking what’s running. Low memory takes priority. This comes from macOS memory pressure. An unavailable reading stays unavailable.
- The app list shows regular apps, even when background helpers use more resources. Each row shows the app’s own memory or its recent processor use across all cores. The time interval differs from the system reading and the rows exclude helpers, so the numbers may not add up.
- **Advanced** shows individual processes, including system services. Here 100% CPU represents one core. Resident memory can include pages shared with other processes. Comparisons match names and process IDs across two checks.
- **Startup** opens Login Items. Expand **Background services** to see the files macOS uses to start services, including inactive ones.
- **Downloads** reviews local files of at least 1 MB on request. It groups equal sizes before reading contents to compare SHA-256 hashes. It skips hidden entries, links and dataless items. The scan stops after 60,000 entries and limits hashing to 8 GB. Review duplicates, files of at least 100 MB, installers and items last modified at least 90 days ago. Open a file in Quick Look or preview a backup.
- **App sizes** measures top-level app bundles in both Applications folders. **Mac settings** opens Apple’s tools. The app never automatically quits processes, changes login settings or removes apps.
- Choose **Take a quick tour** on first launch. The waveform button reopens the tour and controls the original ambient score, sound effects and volume. Music and effects start off. Existing preferences carry over. With effects enabled, a successful cleanup plays one soft note. The per-item progress updates and automatic storage refresh are silent. Playback uses local Web Audio and pauses when the window is hidden.

## Space Explorer and backups

![Space Explorer showing the sizes of sample folders.](images/space-explorer.webp)

Use **Command-F** to filter the current folder. Escape clears the filter. Select a row with the arrow keys and press Return to open a folder. Space Explorer reports physical disk usage, skips cloud-only content and counts hard-linked files once per scan.

Choose **Back up** on a file or folder, or open **Backups** to pick one. Choose a destination outside the folder you’re backing up. **Preview** counts files and their sizes without opening their contents. Download cloud-only items in Finder first. Links and special files stop the backup.

For local archives, kinda clean compares the copy with the original using SHA-256 checksums. If you choose to move the original to Trash, it checks the source again first. A checksum mismatch leaves the original in place. Some external drives store Mac metadata in extra files, which can cause a mismatch.

Remote transfers keep the original. Check the copy at the destination before removing anything.

## Local data and scan rules

- On macOS, kinda clean stores settings and activity in `~/Library/Application Support/kinda-clean/`. In Finder, press **Shift-Command-G** and paste that path. Smart Care reads [the default rules](../rules/default-rules.toml) and applies overrides from `rules.toml` in that folder.
- The Rust core checks protected paths, symlink ancestors, open apps and file identities. It binds a plan to the reviewed paths, actions, sizes and fingerprints. It records activity in `audit.jsonl` in the same folder and reports any failure to save a cleanup result.
- Smart Care uses the same local [dusk](../apps/desktop/public/film/dusk.webp) and [dune](../apps/desktop/public/film/dune.webp) landscapes as the home screen. Its [line icons](../apps/desktop/src/components/CareSymbols.tsx) stay below the horizon in the desktop results view.
- The CLI supports JSON output and a local MCP server for Frontier, T3 Code and other clients.

## Command line and MCP

```bash
cargo build --locked --release --bin kinda-clean
./target/release/kinda-clean status
./target/release/kinda-clean smartcare
./target/release/kinda-clean space ~
./target/release/kinda-clean health
./target/release/kinda-clean downloads
./target/release/kinda-clean apps
./target/release/kinda-clean --json plan
# Paste the selection_version from the plan when prompted.
read -r selection_version
./target/release/kinda-clean --json apply --token "$selection_version"
```

The CLI previews the plan by default. Review the paths and actions before adding `--execute`. Items marked `permanent` bypass Trash. The desktop Undo button covers only the current desktop cleanup.

The MCP tools `health_snapshot`, `review_downloads` and `app_inventory` expose process names or file paths to the connected client. Only enable the server for trusted clients. These results are separate from the summary in **Ask your agent**.

The MCP server also offers cleanup and backup tools. They default to a dry run. A client can request a real operation by setting `dry_run` to `false`. Only connect clients you trust to make those changes.

To run the server, use `cargo install --locked --path crates/kc-cli` from the repository root. Make sure the client can find `kinda-clean` on its PATH, or give it the absolute path to the binary. For clients with JSON configuration, use the following entry.

```json
{
  "mcpServers": {
    "kinda-clean": {
      "command": "kinda-clean",
      "args": ["mcp"]
    }
  }
}
```

## Backup profiles

The app looks for writable backup drives and remotes from `rclone listremotes`. To add a custom destination, edit `~/Library/Application Support/kinda-clean/config.toml` and restart the app. For example, if an rclone remote named `archive` already exists, this profile uses it.

```toml
[[offload_profiles]]
id = "work-archive"
name = "Work archive"
transport = "rclone"
destination = "archive:mac-backups"
extra_args = ["--checksum"]
```

For a custom rclone wrapper, set `binary_override` in the profile to its absolute path. Use only executables you trust. Keep credentials in your backup tool. Preview the destination and confirm that your backup arrived before removing the original.
