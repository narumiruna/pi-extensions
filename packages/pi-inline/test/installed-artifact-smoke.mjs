import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, stat, writeFile } from "node:fs/promises";
import { findPackageJSON } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [target, hostRoot] = process.argv.slice(2);
assert.ok(target, "Usage: node installed-artifact-smoke.mjs <package-directory|entry-file> [host-npm-root]");
assert.ok(!process.env.NODE_PATH, "Unset NODE_PATH to test package-local dependencies");
const entry = await realpath(resolve(target));
const expectedEntry = (await stat(entry)).isDirectory() ? join(entry, "dist/index.ts") : entry;
const host = hostRoot ? pathToFileURL(join(resolve(hostRoot), "package.json")) : import.meta.url;
function sdkEntry(name, from) {
  const manifest = findPackageJSON(name, from);
  assert.ok(manifest, `Could not find the host ${name} package`);
  return pathToFileURL(join(dirname(manifest), "dist/index.js")).href;
}
const cwd = await mkdtemp(join(await realpath(tmpdir()), "pi-inline-jiti-"));
const agentDir = join(cwd, "agent");
process.env.PI_CODING_AGENT_DIR = agentDir;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAEklEQVR4nGP8z4AdMOEQp4sEAJiFAQtsMIKbAAAAAElFTkSuQmCC";

try {
  await mkdir(agentDir);
  await writeFile(join(cwd, "fixture.png"), Buffer.from(PNG, "base64"));
  await writeFile(
    join(agentDir, "pi-inline.json"),
    JSON.stringify({ promptHintText: "Fixture hint", copyButtonStyle: "text" }),
  );
  const codingAgent = sdkEntry("@earendil-works/pi-coding-agent", host);
  const {
    AssistantMessageComponent,
    DefaultResourceLoader,
    getMarkdownTheme,
    initTheme,
    SessionManager,
    SettingsManager,
  } = await import(codingAgent);
  const { createInteractiveTuiReference } = await import(
    new URL("./modes/interactive/tui-renderer.js", codingAgent).href
  );
  const {
    getKeybindings,
    getOsc8LinkAtColumn,
    getPngDimensions,
    Markdown,
    ProcessTerminal,
    rgbColor,
    ScrollView,
    setCapabilityOverrides,
    setCellDimensions,
    stripTerminalSequences,
    TuiAltScreen,
    visibleWidth,
  } = await import(sdkEntry("@earendil-works/pi-tui", codingAgent));
  const settingsManager = SettingsManager.inMemory({});
  const loader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noThemes: true,
    additionalExtensionPaths: [entry],
  });
  await loader.reload();
  const loaded = loader.getExtensions();
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
  const [extension] = loaded.extensions;
  assert.equal(extension.resolvedPath, expectedEntry);
  assert.deepEqual([...extension.commands.keys()], ["inline"]);
  assert.equal(extension.tools.size, 0);
  assert.ok(extension.markdownTransformer);
  loaded.runtime.getSettings = () => settingsManager.getSettings();

  initTheme("dark");
  setCapabilityOverrides({ hyperlinks: true, images: "kitty" });
  setCellDimensions({ widthPx: 9, heightPx: 18 });
  const terminal = new ProcessTerminal();
  Object.defineProperties(terminal, { columns: { value: 80 }, rows: { value: 24 } });
  let sendInput;
  terminal.start = (onInput) => {
    sendInput = onInput;
  };
  terminal.stop = terminal.write = terminal.hideCursor = terminal.showCursor = () => {};
  const copied = [];
  const tui = new TuiAltScreen(terminal, false, undefined, {
    copyOnSelect: true,
    copySelection: async (text) => {
      copied.push(text);
      return true;
    },
  });
  tui.requestRender = () => {};
  const tuiReference = createInteractiveTuiReference(() => tui);
  const theme = {
    colors: new Proxy({}, { get: () => rgbColor(88, 60, 137) }),
    fg: (_role, text) => text,
    bg: (_role, text) => text,
    style: (text) => text,
    bold: (text) => text,
    getBgAnsi: () => "",
  };
  let widget;
  let menu;
  const notices = [];
  const ctx = {
    cwd,
    hasUI: true,
    mode: "tui",
    sessionManager: SessionManager.inMemory(cwd),
    ui: {
      setWidget(_key, factory) {
        widget?.dispose?.();
        widget = factory?.(tuiReference, theme);
      },
      async custom(factory) {
        const done = Promise.withResolvers();
        const component = await factory(tui, theme, getKeybindings(), done.resolve);
        try {
          menu = stripTerminalSequences(component.render(80).join("\n"));
          component.handleInput("\x03");
          return await done.promise;
        } finally {
          component.dispose?.();
        }
      },
      notify: (...notice) => notices.push(notice),
    },
  };
  const handlers = extension.handlers;
  const originalListeners = process.stdin.listenerCount("data");
  try {
    for (const handler of handlers.get("session_start") ?? []) await handler({ type: "session_start" }, ctx);
    assert.ok(widget, "no startup widget mounted");
    const options = { sections: { other: "Unchanged" } };
    for (const handler of handlers.get("before_agent_start") ?? []) {
      await handler({ type: "before_agent_start", systemPromptOptions: options }, ctx);
    }
    assert.deepEqual(options.sections, { other: "Unchanged", inline_formatting: "Fixture hint" });
    const markdown = extension.markdownTransformer.transformer("[Fixture](./fixture.png)\n\n~~~\nbody\n~~~", {
      messageType: "assistant",
      isStreaming: false,
      availableWidth: 80,
    });
    const lines = new Markdown(markdown, 0, 0, getMarkdownTheme()).render(80);
    const labelColumn = visibleWidth("🖼️\u00a0");
    assert.equal(getOsc8LinkAtColumn(lines[0], 0), undefined);
    assert.equal(getOsc8LinkAtColumn(lines[0], labelColumn), "./fixture.png");
    assert.equal(stripTerminalSequences(lines[0]).trimEnd(), "🖼️\u00a0Fixture");
    assert.ok(lines.some((line) => stripTerminalSequences(line).trim() === "📋"));

    await extension.commands.get("inline").handler("", ctx);
    assert.match(menu ?? "", /Inline Settings/u);
    assert.doesNotMatch(menu, /Copy Button Style/u);
    assert.deepEqual(notices, []);

    const table = "| A | B | C | D | E |\n|---|---|---|---|---|\n| 1 | 2 | 3 | 4 | 5 |\n| 6 | 7 | 8 | 9 | 10 |";
    const message = { role: "assistant", content: [{ type: "text", text: table }], stopReason: "stop" };
    const assistant = new AssistantMessageComponent(message, false, getMarkdownTheme(), undefined, 1, [
      extension.markdownTransformer.transformer,
    ]);
    tui.setLayoutRoot(new ScrollView(assistant, { primary: true }));
    tui.start();
    try {
      tui.renderNow();
      const tableLines = tui.getScreenLines().map(stripTerminalSequences);
      const from = tableLines.findIndex((line) => line.includes(" 5 "));
      const to = tableLines.findIndex((line) => line.includes(" 10 "));
      assert.ok(from >= 0 && to > from, "expected to find both rendered table cells");
      const mouse = (button, row, cell, release = false) => {
        const column = tableLines[row].indexOf(` ${cell} `) + 2;
        sendInput(`\x1b[<${button};${column};${row + 1}${release ? "m" : "M"}`);
      };
      mouse(0, from, "5");
      mouse(32, to, "10");
      mouse(0, to, "10", true);
      assert.deepEqual(copied, ["5\n10"], "expected only the selected cells through Pi's TUI reference");
    } finally {
      tui.stop();
    }

    const overlay = Promise.withResolvers();
    let hidden = false;
    tui.getScreenLines = () => lines;
    tui.showOverlay = (component) => {
      overlay.resolve(component);
      return {
        hide: () => {
          hidden = true;
        },
      };
    };
    const originalRaw = Object.getOwnPropertyDescriptor(process.stdin, "isRaw");
    Object.defineProperty(process.stdin, "isRaw", { configurable: true, value: true });
    const deadline = setTimeout(
      () => overlay.reject(new Error("No Kitty preview from the native thumbnail worker")),
      2_000,
    );
    try {
      process.stdin.emit("data", `\x1b[<35;${labelColumn + 1};1M`);
      const [preview] = (await overlay.promise).render(80);
      assert.ok(preview.includes("\x1b_Ga=T,f=100"), "preview does not contain a Kitty PNG upload");
      const payload = preview.split("\x1b_G")[1].split("\x1b\\")[0];
      assert.deepEqual(getPngDimensions(payload.slice(payload.indexOf(";") + 1)), { widthPx: 8, heightPx: 6 });
    } finally {
      clearTimeout(deadline);
      if (originalRaw) Object.defineProperty(process.stdin, "isRaw", originalRaw);
      else delete process.stdin.isRaw;
    }
    for (const handler of handlers.get("session_shutdown") ?? []) await handler({ type: "session_shutdown" }, ctx);
    assert.equal(widget, undefined);
    assert.equal(Object.hasOwn(tui, "getSelectionBounds"), false);
    assert.equal(hidden, true);
    assert.equal(process.stdin.listenerCount("data"), originalListeners);
  } finally {
    widget?.dispose?.();
    process.stdin.pause();
  }
} finally {
  await rm(cwd, { recursive: true, force: true });
}
console.log("Inline Jiti settings and native image preview passed.");
