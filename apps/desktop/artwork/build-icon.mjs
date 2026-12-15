// Run from apps/desktop with node artwork/build-icon.mjs.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const scratch = mkdtempSync(join(tmpdir(), "clean-icon-"));
try {
  execFileSync("pnpm", ["tauri", "icon", "artwork/icon.svg", "-o", scratch]);
  for (const file of ["icon.icns", "icon.png"])
    copyFileSync(join(scratch, file), join("src-tauri/icons", file));
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
