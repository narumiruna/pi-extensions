import { execFileSync } from "node:child_process";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CodeBlockCopyButtonPosition, CodeBlockCopyMode } from "../src/settings.js";

vi.mock("node:fs/promises", { spy: true });

let base: string;
let agentDir: string;
let settingsFile: string;
let settings: typeof import("../src/settings.js");
const defaultSnapshot = {
  codeBlockCopyMode: "button",
  codeBlockCopyButtonPosition: "left",
};
const blockedSnapshot = { ...defaultSnapshot, codeBlockCopyMode: "off", saveBlocked: true };
const signal = new AbortController().signal;

beforeEach(async () => {
  base = await realpath(await mkdtemp(join(tmpdir(), "pi-inline-settings-")));
  agentDir = join(base, "agent");
  settingsFile = join(agentDir, "pi-inline.json");
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("HOME", join(base, "home"));
  vi.resetModules();
  settings = await import("../src/settings.js");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  await rm(base, { recursive: true, force: true });
});

async function setSource(text: string): Promise<void> {
  await mkdir(agentDir, { recursive: true });
  await writeFile(settingsFile, text);
}

async function setDocument(value: unknown): Promise<string> {
  const source = JSON.stringify(value);
  await setSource(source);
  return source;
}

async function expectIntact(source: string): Promise<void> {
  expect(await readFile(settingsFile, "utf8")).toBe(source);
  expect(await readdir(agentDir)).toEqual(["pi-inline.json"]);
}

test("loads defaults and leaves a missing user settings directory untouched until a changed save", async () => {
  expect(settings.CODE_BLOCK_COPY_MODES).toEqual(["click", "button", "off"]);
  expect(settings.DEFAULT_CODE_BLOCK_COPY_MODE).toBe("button");
  expect(settings.CODE_BLOCK_COPY_BUTTON_POSITIONS).toEqual(["left", "right"]);
  expect(settings.DEFAULT_CODE_BLOCK_COPY_BUTTON_POSITION).toBe("left");
  await expect(settings.loadInlineSettings(signal)).resolves.toEqual(defaultSnapshot);
  await expect(settings.saveCodeBlockCopyMode("button", "button", signal)).resolves.toBe(false);
  await expect(settings.saveCodeBlockCopyButtonPosition("left", "left", signal)).resolves.toBe(false);
  await expect(lstat(agentDir)).rejects.toMatchObject({ code: "ENOENT" });
  expect(open).not.toHaveBeenCalled();
  expect(writeFile).not.toHaveBeenCalled();

  await expect(settings.saveCodeBlockCopyMode("button", "off", signal)).resolves.toBe(true);
  expect(JSON.parse(await readFile(settingsFile, "utf8"))).toEqual({ codeBlockCopyMode: "off" });
  if (process.platform !== "win32") expect((await lstat(settingsFile)).mode & 0o777).toBe(0o600);
  expect(await readdir(agentDir)).toEqual(["pi-inline.json"]);
});

test.for([undefined, "click", "button", "off"] as const)(
  "loads the copy mode from a sparse file (%j)",
  async (mode) => {
    const source = await setDocument({ codeBlockCopyMode: mode });
    const codeBlockCopyMode = mode ?? "button";
    await expect(settings.loadInlineSettings(signal)).resolves.toEqual({ ...defaultSnapshot, codeBlockCopyMode });
    await expect(settings.saveCodeBlockCopyMode(codeBlockCopyMode, codeBlockCopyMode, signal)).resolves.toBe(false);
    await expectIntact(source);
  },
);

test("persists either explicit position without materializing other defaults", async () => {
  await expect(settings.saveCodeBlockCopyButtonPosition("left", "right", signal)).resolves.toBe(true);
  expect(JSON.parse(await readFile(settingsFile, "utf8"))).toEqual({ codeBlockCopyButtonPosition: "right" });
  await expect(settings.loadInlineSettings(signal)).resolves.toEqual({
    ...defaultSnapshot,
    codeBlockCopyButtonPosition: "right",
  });
  await expect(settings.saveCodeBlockCopyButtonPosition("right", "left", signal)).resolves.toBe(true);
  expect(JSON.parse(await readFile(settingsFile, "utf8"))).toEqual({ codeBlockCopyButtonPosition: "left" });
  await expect(settings.loadInlineSettings(signal)).resolves.toEqual(defaultSnapshot);
});

test.for([
  { promptHintEnabled: true, promptHintText: "  Custom\r\n hint  " },
  { promptHintEnabled: "invalid", promptHintText: null },
  { promptHintEnabled: false, promptHintText: "\x1b[0m" },
])("ignores and preserves retired prompt settings (%j)", async (legacy) => {
  const source = await setDocument({
    ["__proto__"]: { future: true },
    unknown: [false, null, { enabled: true }],
    ...legacy,
    codeBlockCopyMode: "click",
  });
  vi.mocked(lstat).mockClear();
  vi.mocked(realpath).mockClear();
  await expect(settings.loadInlineSettings(signal)).resolves.toEqual({
    ...defaultSnapshot,
    codeBlockCopyMode: "click",
  });
  expect(lstat).toHaveBeenCalledExactlyOnceWith(settingsFile, { bigint: true });
  expect(vi.mocked(realpath).mock.calls.every(([path]) => path === settingsFile)).toBe(true);
  await expectIntact(source);
  await expect(settings.saveCodeBlockCopyMode("click", "off", signal)).resolves.toBe(true);
  await expectIntact(source.replace('"click"', '"off"'));
});

test("edits the last copy mode key and preserves other JSON bytes", async () => {
  const unknown = '"future": [9007199254740993, -0, 1e400, {"codeBlockCopyMode":"unchanged"}]';
  const source = `{
  ${unknown},
  "promptHintText": "  Keep this  ",
  "codeBlockCopyMode": "shadowed",
  "codeBlock\\u0043opyMode": "button"
}\n`;
  await setSource(source);
  await expect(settings.loadInlineSettings(signal)).resolves.toEqual(defaultSnapshot);
  await expect(settings.saveCodeBlockCopyMode("button", "off", signal)).resolves.toBe(true);
  const replaced = source.replace('"button"', '"off"');
  await expectIntact(replaced);
  await expect(settings.saveCodeBlockCopyButtonPosition("left", "right", signal)).resolves.toBe(true);
  await expectIntact(replaced.replace('"off"\n', '"off",\n  "codeBlockCopyButtonPosition": "right"\n'));
});

test.for(["{broken\x1b[31msecret", "null", "[]", '"string"'])("does not replace invalid JSON (%j)", async (source) => {
  await setSource(source);
  await expect(settings.loadInlineSettings(signal)).resolves.toEqual(blockedSnapshot);
  await expect(settings.saveCodeBlockCopyMode("off", "button", signal)).rejects.toThrow(
    "Settings cannot be saved. Repair the user pi-inline.json file and reopen the menu.",
  );
  await expectIntact(source);
});

test("disables copying and blocks saving when the existing file cannot be opened", async () => {
  const source = await setDocument({ codeBlockCopyMode: "button" });
  const denied = Object.assign(new Error("secret path"), { code: "EACCES" });
  vi.mocked(open).mockRejectedValueOnce(denied).mockRejectedValueOnce(denied);
  await expect(settings.loadInlineSettings(signal)).resolves.toEqual(blockedSnapshot);
  await expect(settings.saveCodeBlockCopyMode("off", "click", signal)).rejects.toThrow("Repair the user");
  await expect(settings.loadInlineSettings(signal)).resolves.toEqual(defaultSnapshot);
  await expectIntact(source);
});

test("does not repair invalid UTF-8 in unknown fields", async () => {
  const source = Buffer.concat([Buffer.from('{"unknown":"'), Buffer.from([0xff]), Buffer.from('"}')]);
  await mkdir(agentDir);
  await writeFile(settingsFile, source);
  await expect(settings.loadInlineSettings(signal)).resolves.toEqual(blockedSnapshot);
  await expect(settings.saveCodeBlockCopyMode("button", "off", signal)).rejects.toThrow("Repair the user");
  expect(await readFile(settingsFile)).toEqual(source);
});

test.for([null, true, 0, {}, ["click"], "", "Click", "off "])(
  "disables copying and blocks all saves for an invalid mode (%j)",
  async (mode) => {
    const source = await setDocument({
      codeBlockCopyMode: mode,
      codeBlockCopyButtonPosition: "right",
    });
    await expect(settings.loadInlineSettings(signal)).resolves.toEqual({
      ...blockedSnapshot,
      codeBlockCopyButtonPosition: "right",
    });
    await expect(settings.saveCodeBlockCopyButtonPosition("right", "left", signal)).rejects.toThrow("Repair the user");
    await expect(settings.saveCodeBlockCopyMode("off", "off", signal)).rejects.toThrow("Repair the user");
    await expectIntact(source);
  },
);

test.for([null, true, 0, {}, ["left"], "", "Left", "right "])(
  "uses left but keeps a valid copy mode and blocks all saves for an invalid position (%j)",
  async (position) => {
    const source = await setDocument({
      codeBlockCopyMode: "click",
      codeBlockCopyButtonPosition: position,
    });
    await expect(settings.loadInlineSettings(signal)).resolves.toEqual({
      ...blockedSnapshot,
      codeBlockCopyMode: "click",
    });
    await expect(settings.saveCodeBlockCopyMode("click", "button", signal)).rejects.toThrow("Repair the user");
    await expect(settings.saveCodeBlockCopyButtonPosition("left", "right", signal)).rejects.toThrow("Repair the user");
    await expectIntact(source);
  },
);

test.for([null, {}, [], ["/no-longer-checked"]])(
  "ignores and preserves the removed external preview setting (%j)",
  async (externalPreviewRoots) => {
    const source = `{"externalPreviewRoots": ${JSON.stringify(externalPreviewRoots)}, "codeBlockCopyMode": "button"}`;
    await setSource(source);
    await expect(settings.loadInlineSettings(signal)).resolves.toEqual(defaultSnapshot);
    await expect(settings.saveCodeBlockCopyMode("button", "off", signal)).resolves.toBe(true);
    await expectIntact(source.replace('"button"', '"off"'));
  },
);

test.for(["directory", "symlink", ...(process.platform === "win32" ? [] : ["fifo"])])(
  "does not read or replace a settings %s",
  async (type) => {
    const target = join(base, "other.json");
    await mkdir(agentDir);
    await writeFile(target, '{"codeBlockCopyMode":"click"}');
    if (type === "symlink") await symlink(target, settingsFile, "file");
    else if (type === "fifo") execFileSync("mkfifo", [settingsFile]);
    else await mkdir(settingsFile);
    await expect(settings.loadInlineSettings(signal)).resolves.toEqual(blockedSnapshot);
    await expect(settings.saveCodeBlockCopyMode("off", "button", signal)).rejects.toThrow("Repair the user");
    expect(open).not.toHaveBeenCalled();
    expect(readFile).not.toHaveBeenCalled();
    expect(await readFile(target, "utf8")).toBe('{"codeBlockCopyMode":"click"}');
    expect(await readdir(agentDir)).toEqual(["pi-inline.json"]);
  },
);

test("uses nofollow and closes the handle without reading a different regular file swapped during open", async () => {
  await setDocument({ codeBlockCopyMode: "click" });
  const replacement = join(agentDir, "replacement");
  await writeFile(replacement, '{"codeBlockCopyMode":"off"}');
  const other = await open(replacement, "r");
  const close = vi.spyOn(other, "close");
  vi.mocked(open).mockClear();
  vi.mocked(open).mockImplementationOnce(async () => {
    await rename(replacement, settingsFile);
    return other;
  });
  try {
    await expect(settings.loadInlineSettings(signal)).resolves.toEqual(blockedSnapshot);
    expect(open).toHaveBeenCalledExactlyOnceWith(
      settingsFile,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    expect(readFile).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await other.close();
  }
});

test("rejects an invalid requested copy mode before accessing the file", async () => {
  const invalid = "secret\x1b[0m" as CodeBlockCopyMode;
  await expect(settings.saveCodeBlockCopyMode("click", invalid, signal)).rejects.toThrow(
    "Select Click block, Copy button, or Off for code block copy.",
  );
  expect(lstat).not.toHaveBeenCalled();
});

test("rejects an invalid requested copy button position before accessing the file", async () => {
  const invalid = "secret\x1b[0m" as CodeBlockCopyButtonPosition;
  await expect(settings.saveCodeBlockCopyButtonPosition("left", invalid, signal)).rejects.toThrow(
    "Select Left or Right for the code block copy button position.",
  );
  expect(lstat).not.toHaveBeenCalled();
});

test.for(["text", "icon", { unexpected: true }])(
  "ignores and preserves a retired copy button style (%j)",
  async (style) => {
    const source = await setDocument({ copyButtonStyle: style, future: "keep" });
    await expect(settings.loadInlineSettings(signal)).resolves.toEqual(defaultSnapshot);
    await expectIntact(source);
    await expect(settings.saveCodeBlockCopyButtonPosition("left", "right", signal)).resolves.toBe(true);
    await expect(settings.loadInlineSettings(signal)).resolves.toEqual({
      ...defaultSnapshot,
      codeBlockCopyButtonPosition: "right",
    });
    expect(JSON.parse(await readFile(settingsFile, "utf8"))).toEqual({
      copyButtonStyle: style,
      future: "keep",
      codeBlockCopyButtonPosition: "right",
    });
  },
);

test("orders rapid reads and field updates through a directory alias and rejects stale edits", async () => {
  const actualAgentDir = join(base, "agent-target");
  await mkdir(actualAgentDir);
  await symlink(actualAgentDir, agentDir, "dir");
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  vi.mocked(rename).mockImplementationOnce(async (from, to) => {
    entered.resolve();
    await resume.promise;
    await actual.rename(from, to);
  });
  const first = settings.saveCodeBlockCopyMode("button", "click", signal);
  await entered.promise;
  const afterFirst = settings.loadInlineSettings(signal);
  const position = settings.saveCodeBlockCopyButtonPosition("left", "right", signal);
  const afterPosition = settings.loadInlineSettings(signal);
  const staleMode = expect(settings.saveCodeBlockCopyMode("button", "click", signal)).rejects.toThrow(
    "Settings changed. Reopen the menu before saving.",
  );
  const stalePosition = expect(settings.saveCodeBlockCopyButtonPosition("left", "right", signal)).rejects.toThrow(
    "Settings changed. Reopen the menu before saving.",
  );
  const mode = settings.saveCodeBlockCopyMode("click", "off", signal);
  const afterMode = settings.loadInlineSettings(signal);
  resume.resolve();

  const firstSnapshot = { ...defaultSnapshot, codeBlockCopyMode: "click" };
  const positionSnapshot = { ...firstSnapshot, codeBlockCopyButtonPosition: "right" };
  await expect(first).resolves.toBe(true);
  await expect(afterFirst).resolves.toEqual(firstSnapshot);
  await expect(position).resolves.toBe(true);
  await expect(afterPosition).resolves.toEqual(positionSnapshot);
  await staleMode;
  await stalePosition;
  await expect(mode).resolves.toBe(true);
  await expect(afterMode).resolves.toEqual({ ...positionSnapshot, codeBlockCopyMode: "off" });
  expect(rename).toHaveBeenCalledTimes(3);
  expect(JSON.parse(await readFile(settingsFile, "utf8"))).toEqual({
    codeBlockCopyMode: "off",
    codeBlockCopyButtonPosition: "right",
  });
});

test.for(["write", "rename"])("retains the original bytes and cleans up after a failed %s", async (stage) => {
  const source = await setDocument({ unknown: { nested: true } });
  const error = new Error("secret path\x1b[0m");
  if (stage === "write") vi.mocked(writeFile).mockRejectedValueOnce(error);
  else vi.mocked(rename).mockRejectedValueOnce(error);
  await expect(settings.saveCodeBlockCopyMode("button", "off", signal)).rejects.toThrow(
    "Settings were not saved. Check file permissions and available disk space.",
  );
  expect(rename).toHaveBeenCalledTimes(stage === "write" ? 0 : 1);
  await expectIntact(source);
  await expect(settings.loadInlineSettings(signal)).resolves.toEqual(defaultSnapshot);
  await expect(settings.saveCodeBlockCopyMode("button", "off", signal)).resolves.toBe(true);
});

test.for(["abort", "replace"])("removes the temporary file without publishing on %s during write", async (action) => {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const controller = new AbortController();
  const source = await setDocument({ codeBlockCopyMode: "button" });
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  vi.mocked(writeFile).mockImplementationOnce(async (...args) => {
    await actual.writeFile(...args);
    entered.resolve();
    await resume.promise;
  });
  const pending = settings.saveCodeBlockCopyMode("button", "off", controller.signal);
  await entered.promise;
  const replacement = '{"codeBlockCopyMode":"click"}';
  try {
    if (action === "abort") controller.abort(new Error("secret reason"));
    else await actual.writeFile(settingsFile, replacement);
  } finally {
    resume.resolve();
  }
  if (action === "abort") await expect(pending).resolves.toBe(false);
  else await expect(pending).rejects.toThrow("Settings changed. Reopen the menu before saving.");
  expect(rename).not.toHaveBeenCalled();
  await expectIntact(action === "abort" ? source : replacement);
});

test("awaits a rename that has started before reporting the committed save, even after abort", async () => {
  const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
  const controller = new AbortController();
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  vi.mocked(rename).mockImplementationOnce(async (from, to) => {
    entered.resolve();
    await resume.promise;
    await actual.rename(from, to);
  });
  await setDocument({ codeBlockCopyButtonPosition: "right" });
  const pending = settings.saveCodeBlockCopyMode("button", "click", controller.signal);
  await entered.promise;
  const queued = settings.saveCodeBlockCopyMode("click", "off", controller.signal);
  const queuedPosition = settings.saveCodeBlockCopyButtonPosition("right", "left", controller.signal);
  const cancelledRead = settings.loadInlineSettings(controller.signal);
  const read = settings.loadInlineSettings(signal);
  controller.abort();
  resume.resolve();
  await expect(pending).resolves.toBe(true);
  await expect(queued).resolves.toBe(false);
  await expect(queuedPosition).resolves.toBe(false);
  await expect(cancelledRead).resolves.toEqual({ ...defaultSnapshot, codeBlockCopyMode: "off" });
  await expect(read).resolves.toEqual({
    ...defaultSnapshot,
    codeBlockCopyMode: "click",
    codeBlockCopyButtonPosition: "right",
  });
  expect(rename).toHaveBeenCalledOnce();
  expect(JSON.parse(await readFile(settingsFile, "utf8"))).toEqual({
    codeBlockCopyMode: "click",
    codeBlockCopyButtonPosition: "right",
  });
});
