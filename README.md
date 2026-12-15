# <img src="apps/desktop/src-tauri/icons/icon.png" width="42" height="42" align="center" alt=""> kinda clean.

See where your Mac’s storage went. Review what you can clear, ask your agent what to keep, and undo a cleanup from the results screen.

**[Get the Mac preview](https://github.com/kindafrontier/kinda-clean/releases/tag/v0.2.2)** &nbsp; [Build from source](#build-from-source) &nbsp; [User guide](docs/guide.md) &nbsp; [CLI and MCP](docs/guide.md#command-line-and-mcp)

[![Smart Care shows 5.18 GB of suggested cleanup and five checks over a desert at dusk. Sample data.](docs/images/smart-care.webp)](docs/guide.md#smart-care)

## Try it on your Mac

The preview is for **Apple silicon running macOS 14 or later**. It’s signed ad hoc and hasn’t been notarized by Apple. If macOS blocks the app from opening, you can [build it locally](#build-from-source).

Choose **Scan my Mac** to check caches, protection settings, busy apps, installed applications and duplicate downloads. Scanning leaves your files in place.

- **Clean Up** lets you review the selection. The suggested cleanup moves items to Trash. Use **Undo cleanup** before leaving the results. Permanent removal takes a separate confirmation.
- **[Performance](docs/guide.md#performance-and-sound)** tells you when memory is low or the processor is busy. Switch to an app, pause a task and check again to see what changed.
- **[Space Explorer](docs/guide.md#space-explorer-and-backups)** shows which folders take up space on disk. Open a folder, preview a file or back it up.
- **[Ask your agent](docs/guide.md#ask-your-agent)** starts with local answers. Preview the summary before sending it to T3 Code, Frontier or Codex. The summary omits filenames, paths and contents. Your question goes as written.

[![Space Explorer’s disk chart beside a folder list and details for Library. Sample data.](docs/images/space-explorer.webp)](docs/guide.md#space-explorer-and-backups)

## Build from source

On a Mac with Xcode Command Line Tools, install stable Rust, Node.js 22.13 or later and pnpm 11. From the repository root, run the following commands.

```sh
cd apps/desktop
pnpm install --frozen-lockfile
pnpm tauri build --bundles app
open "src-tauri/target/release/bundle/macos/kinda clean.app"
```

For development, use `pnpm tauri dev`. To explore the interface with sample data, use `pnpm dev` and open the local address Vite prints.

## Contribute

The [desktop app](apps/desktop) uses Tauri and React. The [Rust workspace](crates) also powers the CLI and MCP server. You can inspect [the cleanup rules](rules/default-rules.toml) without building the app.

[How to test a change](CONTRIBUTING.md) &nbsp; [Report an issue](https://github.com/kindafrontier/kinda-clean/issues) &nbsp; [Apache 2.0](LICENSE) &nbsp; [Notices](NOTICE)
