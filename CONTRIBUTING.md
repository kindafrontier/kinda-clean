# Contributing to kinda clean.

For a bug report, include the app version, macOS version, processor and the shortest steps that reproduce the issue. Use sample paths. Remove personal information from screenshots and logs. Keep scan reports, agent prompts, access tokens and backup destinations out of public issues.

## Run the checks

Use stable Rust with the 2024 edition. From the repository root, run the Rust tests.

```sh
cargo test --workspace --locked
```

The following optional test on macOS creates 40 temporary items. It moves only those fixtures to Trash, restores them, then removes them.

```sh
cargo test --locked -p kc-core forty_quiet_moves_and_exclusive_restore -- --ignored
```

From the repository root, build the desktop frontend. Run the browser tests with Playwright installed in a temporary folder.

```sh
cd apps/desktop
pnpm install --frozen-lockfile
pnpm build
tools=$(mktemp -d)
npm install --prefix "$tools" playwright
"$tools/node_modules/.bin/playwright" install chromium webkit
NODE_PATH="$tools/node_modules" node tests/cleanup.cjs
```

The tests use an in-memory Tauri bridge. They cover cleanup, undo, partial failures, sound effects, keyboard navigation and agent messages without sending a request to a provider.

## Open a pull request

Describe what changes for someone using the app and list the checks you ran. Include a screenshot with sample data for a visual change. If you add a cleanup rule, include a temporary fixture showing what it selects and what it must leave alone. Cover the dry run and the actual change on fixtures before proposing a new file operation.
