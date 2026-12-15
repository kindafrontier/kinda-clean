// Exercise the production frontend with an in-memory Tauri bridge. Requests
// never reach a user account, provider, Finder, native target, or server.
// Build first, then run with Playwright installed: node tests/cleanup.cjs
const assert = require("node:assert/strict");
const path = require("node:path");
const { webkit, chromium } = require("playwright");

function bridge(mode) {
  if (mode !== "default") localStorage.setItem("audio.effects", "true");
  window.calls = [];
  window.notes = [];
  if (window.OscillatorNode) {
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) {
      window.notes.push(this.frequency.value);
      return start.apply(this, args);
    };
  }
  const volume = {
    total_bytes: 500e9,
    used_bytes: 450e9,
    available_bytes: 50e9,
    used_percent: 90,
    filesystem: "APFS",
  };
  const cache = {
    label: "cache",
    rule_id: "macos.user_caches",
    rule_name: "App caches",
    safety: "safe",
    category: "system_junk",
    file_count: 1,
    auto_select: true,
    bytes: 2e6,
    blocked_by_app: null,
    delete_mode: "trash",
    description: "Can rebuild",
  };
  const rows = Array.from({ length: 40 }, (_, i) => ({
    ...cache,
    id: "cache-" + i,
    path: "/fixture/" + i + "/cache",
  }));
  const excluded = [
    { id: "busy", blocked_by_app: "Busy" },
    { id: "permanent", delete_mode: "permanent" },
    { id: "log", rule_id: "macos.user_logs" },
    { id: "manual", auto_select: false },
    { id: "review", safety: "review" },
  ].map((i) => ({ ...cache, path: "/fixture/" + i.id, ...i }));
  const inventory = () => ({
    ...{
      volume,
      scanned_at: new Date(0).toISOString(),
      categories: [],
      maintenance: { tasks: [] },
      rule_count: 7,
    },
    items:
      mode === "empty"
        ? []
        : mode === "manual"
          ? excluded
          : rows.concat(excluded),
  });
  const callbacks = new Map();
  let next = 1;
  window.__TAURI_INTERNALS__ = {
    transformCallback(callback) {
      callbacks.set(next, callback);
      return next++;
    },
    unregisterCallback(id) {
      callbacks.delete(id);
    },
    async invoke(cmd, args) {
      window.calls.push({ cmd, args });
      if (cmd === "bootstrap_state")
        return {
          volume,
          config: { theme: "blue-hour", paper_companion: false },
          protected_paths: [],
          audit: [],
          integrations: { profiles: [] },
          cached_space: null,
        };
      if (cmd === "save_preferences") return;
      if (cmd === "run_smartcare_scan") return inventory();
      if (cmd === "choose_backup_source") return window.pickFile ?? null;
      if (cmd === "available_assistants")
        return mode === "advice" ? ["frontier", "codex", "t3"] : [];
      if (cmd === "choose_project_folder") return "/fixture/private/project";
      if (cmd === "ask_assistant") {
        if (window.failed) throw Error("Check your connection");
        if (window.deferred)
          await new Promise((resolve) => {
            window.reply = resolve;
          });
        return 'Keep the logs. <img src=x onerror="window.executed=true">';
      }
      if (cmd === "health_snapshot") {
        if (window.failed) throw Error("unavailable");
        const logic = {
          name: "Logic Pro",
          pid: 31,
          launched: "457.4",
          cpu: 334,
          memory: 3 * 1024 ** 3,
        };
        return {
          logical_cpus: 8,
          cpu_percent: 86,
          memory_bytes: 16 * 1024 ** 3,
          swap_bytes: 6.46e9,
          memory_pressure: "normal",
          apps: [logic],
          agents: ["/Library/LaunchAgents/com.example.helper.plist"],
          processes: [
            { name: "top", pid: 53708, cpu: 552.1, memory: 1e6 },
            { name: "WindowServer", pid: 398, cpu: 45.1, memory: 20e6 },
            {
              name: "Frontier Helper (Renderer)",
              pid: 40663,
              cpu: 19.9,
              memory: 9e8,
            },
            logic,
          ],
          ...window.sample,
        };
      }
      if (cmd === "show_application") {
        if (window.changed)
          throw Error("Check again to refresh the list of open apps.");
        return;
      }
      if (cmd === "scan_activity")
        return {
          candidates:
            mode === "partial"
              ? [
                  {
                    pid: 53,
                    launched: "45",
                    name: "Busy",
                    cpu: 15,
                    memory: 1e9,
                  },
                ]
              : [],
          processes: [],
          agents: [],
          swap_bytes: null,
          memory_bytes: null,
        };
      if (cmd === "protection_status")
        return { filevault: true, gatekeeper: null, integrity: false };
      if (cmd === "inspect_library") throw Error("permission denied");
      if (cmd === "create_cleanup_plan" || cmd === "review_recent_cleanup") {
        const permanent = cmd === "review_recent_cleanup";
        if (permanent && window.denyTrash)
          throw Error(
            "Couldn’t verify all the files in Trash. Nothing was deleted.",
          );
        const items = rows.map((item) =>
          permanent
            ? {
                ...item,
                path: "/fixture/.Trash/" + item.id,
                rule_id: "macos.user_trash",
                mode: "permanent",
              }
            : { ...item, mode: "trash" },
        );
        if (window.change) Object.assign(items[0], window.change);
        return {
          selection_version: permanent ? "free" : "clean",
          items,
          item_count: items.length,
          total_bytes: 80e6,
        };
      }
      if (cmd === "apply_cleanup_plan") {
        const permanent = args.selectionVersion === "free";
        const post = callbacks.get(args.onProgress.id);
        for (let n = 1; n <= 40; n++) {
          post({ index: n - 1, message: [n, 40] });
          if (n === 20) await new Promise((r) => setTimeout(r, 200));
        }
        post({ index: 40, end: true });
        const partial = mode === "partial";
        return {
          selection_version: args.selectionVersion,
          dry_run: false,
          undo_count: permanent ? 0 : partial ? 39 : 40,
          succeeded_count: partial ? 39 : 40,
          failed_count: partial ? 1 : 0,
          reclaimed_bytes: partial ? 78e6 : 80e6,
          results: rows.map((i, n) => ({
            ...i,
            ok: !partial || n !== 39,
            error: partial && n === 39 ? "File changed" : null,
            mode: permanent ? "permanent" : "trash",
          })),
        };
      }
      if (cmd === "request_quit") throw Error("application changed");
      if (cmd === "undo_cleanup")
        return { restored: 40, errors: [], audit_error: null };
      if (cmd === "get_audit_log") return [];
      throw Error("Unexpected command " + cmd);
    },
  };
}

async function start(browser, mode) {
  const page = await browser.newPage({
    viewport: { width: 960, height: 640 },
    reducedMotion: mode === "default" ? "reduce" : "no-preference",
  });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.hostname !== "test.invalid") return route.abort();
    return route.fulfill({
      path: path.join(
        __dirname,
        "../dist",
        u.pathname === "/" ? "index.html" : u.pathname,
      ),
    });
  });
  await page.addInitScript(bridge, mode);
  await page.goto("https://test.invalid/");
  const btn = (name) =>
    page.getByRole("button", { name, exact: typeof name === "string" });
  const click = (name) => btn(name).click();
  const calls = (cmd) =>
    page.evaluate(
      (cmd) => window.calls.filter((c) => c.cmd === cmd).map((c) => c.args),
      cmd,
    );
  return { page, btn, click, calls, errors };
}

async function performanceOverview(browser) {
  const { page, btn, click, calls, errors } = await start(browser, "default");
  await btn("Scan my Mac").waitFor();
  assert.equal((await calls("health_snapshot")).length, 0);
  await click("Performance");
  const reading = page.locator(".mac-reading");
  const visible = page.locator("section:not([hidden])");
  await reading.waitFor();
  assert.equal((await calls("health_snapshot")).length, 1);
  assert.match(await reading.innerText(), /Your Mac is\s+busy\./);
  assert.match(await reading.innerText(), /86% in use/);
  assert.match(await reading.innerText(), /Switch to Logic Pro/);
  assert.doesNotMatch(
    await visible.innerText(),
    /top\b|snapshot|swap|WindowServer|PID|Helper|552|334/,
  );
  await click("Show Logic Pro");
  assert.deepEqual(await calls("show_application"), [
    { pid: 31, launched: "457.4" },
  ]);
  await page.evaluate(() => {
    window.changed = true;
  });
  await click("Show Logic Pro");
  await page.getByText(/refresh the list/).waitFor();
  const details = page.locator(".health-more summary");
  await details.focus();
  await page.keyboard.press("Enter");
  assert.match(await visible.innerText(), /PID 53708/);
  assert.match(await visible.innerText(), /16 GB installed/);
  assert.match(await visible.innerText(), /WindowServer/);
  await click("Memory");
  await details.click();
  const recheck = async (sample) => {
    await page.evaluate((s) => {
      window.sample = s;
    }, sample);
    await click("Check again");
  };
  await recheck({ cpu_percent: 20, memory_pressure: "critical" });
  assert.match(await reading.innerText(), /very low/);
  assert.match(await reading.innerText(), /save your work/);
  assert.match(await reading.innerText(), /fell from 86% to 20%/);
  await recheck({ cpu_percent: 18 });
  assert.match(await reading.innerText(), /Memory is back to normal/);
  assert.match(await reading.innerText(), /leave your apps open/);
  await recheck({ cpu_percent: 94, apps: [] });
  assert.doesNotMatch(await reading.innerText(), /Logic Pro|top\b/);
  await btn("Activity Monitor").waitFor();
  await recheck({ cpu_percent: null, memory_pressure: null, apps: [] });
  assert.match(await reading.innerText(), /missing/);
  assert.doesNotMatch(await reading.innerText(), /Normal|0%/);
  await page.evaluate(() => {
    window.failed = true;
  });
  await click("Check again");
  await page.getByText(/last reading is still shown/).waitFor();
  await page.evaluate(() => {
    window.failed = false;
  });
  await recheck({ cpu_percent: 43 });
  assert.equal(await page.getByRole("alert").count(), 0);
  await click("Startup");
  assert.doesNotMatch(await visible.innerText(), /\.plist/);
  await page.getByText(/Background services/).click();
  assert.match(await visible.innerText(), /com.example.helper.plist/);
  assert.deepEqual(await calls("request_quit"), []);
  assert.deepEqual(errors, []);
  await page.close();
  console.log(
    "Performance · plain-language advice, show app, process details, comparison, unknown and retry",
  );
}

async function advice(browser) {
  const { page, btn, click, calls, errors } = await start(browser, "advice");
  const question = page.getByRole("textbox", { name: "Ask about this scan" });
  const ask = () => click("Ask your agent");
  const text = () => page.locator(".local-notes p").innerText();
  await click("Scan my Mac");
  await btn("Clean Up…").waitFor();
  await ask();
  assert.match(await text(), /80[.]0 MB/);
  assert.equal(await question.inputValue(), "");
  await click("What should I keep?");
  assert.match(await text(), /logs/);
  await click("How much space?");
  assert.match(await text(), /50[.]0 GB/);
  await page.keyboard.press("Escape");
  await click("Clean Up…");
  const details = page.locator(".quick-group summary:visible");
  await details.click();
  const first = page.locator(".review-file input").first();
  await first.uncheck();
  await ask();
  assert.match(await text(), /selected 78[.]0 MB/);
  const agent = page.getByRole("combobox", { name: "Agent" });
  assert.equal(await agent.inputValue(), "codex");
  assert(await btn("Send").isDisabled());
  await question.fill("What can I keep?");
  await question.press("Shift+Enter");
  assert.deepEqual(await calls("ask_assistant"), []);
  await click("Preview");
  const prompt = await page.locator(".message-preview pre").textContent();
  assert.match(prompt, /39 selected/);
  assert.doesNotMatch(prompt, /fixture|Busy|cache-1|Users|private/);
  assert.deepEqual(await calls("ask_assistant"), []);
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    window.deferred = true;
  });
  await question.press("Enter");
  await page.getByText("Waiting for Codex…").first().waitFor();
  await page.keyboard.press("Escape");
  assert.equal(await first.isChecked(), false);
  await page.waitForFunction(() => typeof window.reply === "function");
  await page.evaluate(() => {
    window.deferred = false;
    window.reply();
  });
  await ask();
  const reply = page.locator(".advice-text").first();
  await reply.waitFor();
  assert.match(await reply.innerText(), /<img/);
  assert.equal(await page.locator(".advice-text img").count(), 0);
  assert.deepEqual(await calls("ask_assistant"), [
    { client: "codex", project: "", prompt },
  ]);
  await question.fill("Are logs useful?");
  await click("Preview");
  assert.match(
    await page.locator(".message-preview pre").textContent(),
    /Previous answer/,
  );
  await page.keyboard.press("Escape");
  await agent.selectOption("frontier");
  await click("Send");
  await page.getByLabel("Project folder or ID").waitFor();
  assert.equal((await calls("ask_assistant")).length, 1);
  await click("Browse…");
  await btn("project").waitFor();
  await click("project");
  await page.getByLabel("Project folder or ID").fill("never-use-this-id");
  await page.keyboard.press("Escape");
  await btn("project").waitFor();
  await click("Preview");
  const scoped = await page.locator(".message-preview pre").textContent();
  assert.doesNotMatch(scoped, /Previous|fixture|private|<img/);
  assert.equal((await calls("choose_project_folder")).length, 1);
  await click("Send");
  await reply.waitFor();
  assert.deepEqual((await calls("ask_assistant"))[1], {
    client: "frontier",
    project: "/fixture/private/project",
    prompt: scoped,
  });
  await click("Start over");
  await page.evaluate(() => {
    window.failed = true;
  });
  await question.fill("Why?");
  await click("Send");
  await page.getByText(/Check your connection/).waitFor();
  assert.equal(await question.inputValue(), "Why?");
  await page.keyboard.press("Escape");
  assert.equal(await first.isChecked(), false);
  await click("Select all");
  await click("Clear all");
  await ask();
  assert.match(await text(), /No files selected/);
  assert.deepEqual(await calls("apply_cleanup_plan"), []);
  assert.deepEqual(await calls("request_quit"), []);
  assert.deepEqual(errors, []);
  await page.close();
  console.log(
    "Advice · local answers, selection, message preview, follow-up, project isolation and error recovery",
  );
}

async function verify(browser, mode) {
  const { page, btn, click, calls, errors } = await start(browser, mode);
  const notes = () => page.evaluate(() => window.notes);
  async function checkArtwork(expected) {
    const marks = await page
      .locator(".care-window .care-icon:visible")
      .evaluateAll((elements) =>
        elements.map((el) => {
          const svg = el.querySelector("svg");
          const { width, height } = svg.getBoundingClientRect();
          return {
            name: Array.from(el.classList)
              .find((c) => c.startsWith("symbol-"))
              .slice(7),
            shape: svg.innerHTML,
            size: Math.min(width, height),
          };
        }),
      );
    assert.deepEqual(
      marks.map((m) => m.name),
      expected,
    );
    assert.equal(new Set(marks.map((m) => m.shape)).size, expected.length);
    assert(marks.every((m) => m.shape && m.size >= 27 && m.size <= 60));
    assert.equal(await page.locator(".film-print").count(), 0);
  }
  await click("Scan my Mac");
  await page.getByText("1 off", { exact: true }).waitFor();
  assert.equal(await page.getByText("Unavailable", { exact: true }).count(), 2);
  await checkArtwork([
    "cleanup",
    "protection",
    "activity",
    "apps",
    "downloads",
  ]);
  assert.match(
    await page
      .locator(".shell")
      .evaluate((el) => getComputedStyle(el, "::after").backgroundImage),
    /dusk[.]webp/,
  );
  await click(/^Protection/);
  await page.getByText("Unknown", { exact: true }).waitFor();
  await click("Close");
  if (["empty", "manual"].includes(mode)) {
    assert.equal(await btn("Clean Up…").count(), 0);
    if (mode === "manual") await btn("Review files").waitFor();
  } else {
    await click("Clean Up…");
    await page.keyboard.press("Escape");
    await btn("Clean Up…").waitFor();
    assert.equal((await calls("create_cleanup_plan")).length, 0);
    await click("Clean Up…");
    await checkArtwork(["cleanup"]);
    const summary = page.locator(".quick-group summary:visible");
    assert.equal(await summary.count(), 1);
    await summary.click();
    const files = page.locator(".quick-group .review-file input");
    assert.equal(await files.count(), 40);
    await files.first().uncheck();
    assert(
      await page
        .getByRole("checkbox", { name: "App caches", exact: true })
        .evaluate((el) => el.indeterminate),
    );
    await files.first().check();
    await summary.click();
    await click("Clear all");
    assert(await btn("Clean Up").isDisabled());
    await click("Select all");
    if (mode === "partial") {
      await page.locator(".quit-apps summary").click();
      const candidate = page.getByRole("checkbox", { name: /Busy/ });
      assert(!(await candidate.isChecked()));
      await candidate.check();
      for (const delta of [
        { path: "/different" },
        { bytes: 999 },
        { mode: "permanent" },
        { id: "cache-1" },
      ]) {
        await page.evaluate((delta) => (window.change = delta), delta);
        await click(/Clean Up & quit 1/);
        await page
          .getByRole("alert")
          .filter({ hasText: "Selection changed" })
          .waitFor();
      }
      assert.equal((await calls("apply_cleanup_plan")).length, 0);
      assert.equal((await calls("request_quit")).length, 0);
      await page.evaluate(() => (window.change = null));
    }
    await page.evaluate(() => (window.notes = []));
    const run = btn(mode === "partial" ? /Clean Up & quit 1/ : "Clean Up");
    await run.evaluate((el) => {
      el.click();
      el.click();
    });
    await page.getByText("20 of 40 items", { exact: true }).waitFor();
    await btn("Done").waitFor();
    await page.waitForFunction(() =>
      document.querySelector(".care-finish .care-primary:enabled"),
    );
    if (mode !== "partial") await checkArtwork(["complete"]);
    const plans = await calls("create_cleanup_plan");
    assert.deepEqual(
      plans.at(-1).itemIds,
      Array.from({ length: 40 }, (_, i) => "cache-" + i),
    );
    assert.equal((await calls("inspect_library")).length, 2);
    assert.equal((await calls("apply_cleanup_plan")).length, 1);
    assert.equal((await calls("run_smartcare_scan")).length, 2);
    const audio = await notes();
    assert.equal(audio.length, mode === "sound" ? 1 : 0);
    if (mode === "default") {
      assert.equal(
        await page.evaluate(() => document.getAnimations().length),
        0,
      );
      await page.evaluate(() => (window.denyTrash = true));
      await click("Free space…");
      await page.getByText(/Nothing was deleted/).waitFor();
      await page.evaluate(() => (window.denyTrash = false));
      await click("Free space…");
      await btn("Cancel").waitFor();
      assert(
        await btn("Cancel").evaluate((el) => el === document.activeElement),
      );
      await page.keyboard.press("Escape");
      await page.waitForFunction(
        () => document.activeElement.textContent === "Free space…",
      );
      assert.equal((await calls("apply_cleanup_plan")).length, 1);
      await click("Undo cleanup");
      await page.getByText("restored", { exact: true }).waitFor();
      assert.deepEqual(await calls("undo_cleanup"), [
        { selectionVersion: "clean" },
      ]);
    } else if (mode === "sound") {
      await click("Free space…");
      assert.deepEqual(await calls("review_recent_cleanup"), [
        { selectionVersion: "clean" },
      ]);
      await click(/^Permanently delete /);
      await page.getByText(/40 items permanently deleted/).waitFor();
      assert.deepEqual(
        (await calls("apply_cleanup_plan")).map((p) => p.selectionVersion),
        ["clean", "free"],
      );
      assert.deepEqual(
        (await calls("apply_cleanup_plan")).map((p) => p.recentVersion),
        [null, "clean"],
      );
      assert.equal(await btn("Undo cleanup").count(), 0);
    } else {
      await page.locator(".failures summary").click();
      await page.getByText(/File changed/).waitFor();
      await page.getByText(/Couldn’t request quit/).waitFor();
      assert.deepEqual(await calls("request_quit"), [
        { pid: 53, launched: "45" },
      ]);
      assert.equal(await btn("Free space…").count(), 0);
    }
    assert.deepEqual(await notes(), audio);
    await click("Done");
    await btn("Scan my Mac").waitFor();
    await click("Agents");
    await click("Ask your agent");
    await page.getByRole("region", { name: "Ask your agent" }).waitFor();
    assert.equal(await page.getByRole("dialog").count(), 0);
    await btn("Copy for agent").waitFor();
    await page.keyboard.press("Escape");
    assert.deepEqual(await calls("ask_assistant"), []);
    await click("Backups");
    await click("Choose…");
    const path = page.getByLabel("File or folder");
    assert.equal(await path.inputValue(), "");
    await page.evaluate(() => (window.pickFile = "/fixture/Recording.session"));
    await click("Choose…");
    await page.waitForFunction(
      () =>
        document.getElementById("source").value ===
        "/fixture/Recording.session",
    );
    assert.equal((await calls("choose_backup_source")).length, 2);
    assert.equal((await calls("run_offload")).length, 0);
    assert.deepEqual(await notes(), audio);
    await click("Smart Care");
    await click("Scan my Mac");
    await btn("Clean Up…").waitFor();
    assert.equal(await page.locator(".care-finish:visible").count(), 0);
    console.log(
      mode +
        " · 40 items, one submitted cleanup, " +
        audio.length +
        " scheduled completion tones",
    );
  }
  assert.deepEqual(errors, []);
  await page.close();
}

async function keyboard(browser) {
  const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.setDefaultTimeout(5000);
  await page.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.hostname !== "test.invalid") return route.abort();
    return route.fulfill({
      path: path.join(
        __dirname,
        "../dist",
        u.pathname === "/" ? "index.html" : u.pathname,
      ),
    });
  });
  await page.goto("https://test.invalid/");
  await page
    .getByRole("button", { name: "Space Explorer", exact: true })
    .click();
  const rows = page.locator(".map .file:visible");
  await rows.first().waitFor();
  const initial = await rows.count();
  assert(initial > 1);
  await page.keyboard.press("Meta+f");
  const input = page.getByRole("searchbox");
  await input.waitFor();
  assert(await input.evaluate((el) => el === document.activeElement));
  await input.fill("pICTures");
  assert.equal(await rows.count(), 1);
  assert.equal(await page.locator(".inspect h2").innerText(), "Pictures");
  await input.fill("absent-path");
  assert.equal(await rows.count(), 0);
  assert.equal(await page.locator(".inspect").count(), 0);
  await page.keyboard.press("Escape");
  assert.equal(await rows.count(), initial);
  await rows.first().focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(await rows.nth(1).getAttribute("aria-pressed"), "true");
  await page.keyboard.press("ArrowUp");
  assert.equal(await rows.first().getAttribute("aria-pressed"), "true");
  await page.keyboard.press("Enter");
  await page
    .locator(".map .file", { hasText: "Application Support" })
    .waitFor();
  assert.deepEqual(errors, []);
  await page.close();
  console.log(
    "Space Explorer · search, empty state, Escape, selection and navigation",
  );
}
(async () => {
  for (const engine of [webkit, chromium]) {
    const browser = await engine.launch(
      engine === chromium && process.env.CHROMIUM_PATH
        ? { executablePath: process.env.CHROMIUM_PATH }
        : {},
    );
    try {
      console.log(engine.name());
      await performanceOverview(browser);
      await advice(browser);
      for (const mode of ["default", "sound", "partial", "empty", "manual"])
        await verify(browser, mode);
      await keyboard(browser);
    } finally {
      await browser.close();
    }
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
