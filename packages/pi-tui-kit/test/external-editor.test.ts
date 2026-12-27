import assert from "node:assert/strict";
import childProcess, { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, test, vi } from "vitest";
import { editInExternalEditor } from "../src/external-editor.js";

let root: string;
let drafts: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kit editor-"));
  drafts = join(root, "drafts");
  mkdirSync(drafts);
  for (const key of ["TMPDIR", "TMP", "TEMP"]) vi.stubEnv(key, drafts);
  vi.stubEnv("PATH", root);
  vi.stubEnv("VISUAL", undefined);
  vi.stubEnv("EDITOR", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  try {
    assert.deepEqual(readdirSync(drafts), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function editor(script: string) {
  const program = join(root, "local editor.cjs");
  writeFileSync(
    program,
    `const fs = require("node:fs");
     const { dirname, join } = require("node:path");
     const file = process.argv.at(-1);
     const args = process.argv.slice(2, -1);
     const draft = fs.readFileSync(file, "utf8");
     ${script}`,
  );
  return `"${process.execPath}" "${program}"`;
}

const draft = Array.from({ length: 30 }, (_, i) => `中🙂 ${i} $HOME \`literal\` '"`).join("\n");

test("passes only the private Markdown path and literal arguments, not the draft, to the editor", async () => {
  const command = editor(`fs.writeFileSync(file, JSON.stringify({
    file, args, draft, mode: fs.statSync(file).mode & 0o777, directory: fs.statSync(dirname(file)).mode & 0o777
  }));`);
  const result = await editInExternalEditor(
    draft,
    String.raw`  ${command}  --wait 'two words' --name="some name" "" $HOME * C:\editors\test escaped\ space`,
    new AbortController().signal,
  );
  const received = JSON.parse(result);
  assert.equal(received.draft, draft);
  assert.deepEqual(received.args, [
    "--wait",
    "two words",
    "--name=some name",
    "",
    "$HOME",
    "*",
    "C:\\editors\\test",
    "escaped space",
  ]);
  assert.equal(basename(received.file), "prompt.md");
  assert.equal(dirname(dirname(received.file)), drafts);
  if (process.platform !== "win32") {
    assert.equal(received.mode, 0o600);
    assert.equal(received.directory, 0o700);
  }
});

test("prefers the Pi setting, then VISUAL, then EDITOR, and passes the full draft on every edit", async () => {
  const command = editor('if (args[0] !== "unchanged") fs.appendFileSync(file, "\\n" + args[0]);');
  vi.stubEnv("VISUAL", `${command} visual`);
  vi.stubEnv("EDITOR", `${command} editor`);
  const { signal } = new AbortController();
  const first = await editInExternalEditor(draft, `${command} unchanged`, signal);
  assert.equal(first, draft);
  const withNewline = `${draft}\n`;
  assert.equal(await editInExternalEditor(withNewline, `${command} unchanged`, signal), withNewline);
  const second = await editInExternalEditor(first, "  ", signal);
  assert.equal(second, `${draft}\nvisual`);
  vi.stubEnv("VISUAL", undefined);
  assert.equal(await editInExternalEditor(second, undefined, signal), `${draft}\nvisual\neditor`);
});

test("uses Pi's platform default with inherited stdio and no shell when no command is set", async () => {
  const launch = vi.spyOn(childProcess, "spawn").mockImplementation(() => {
    throw new Error("synthetic launch failure");
  });
  await assert.rejects(
    editInExternalEditor(draft, undefined, new AbortController().signal),
    /synthetic launch failure/,
  );
  const [command, args, options] = launch.mock.calls[0];
  assert.equal(command, process.platform === "win32" ? "notepad" : "nano");
  assert.equal(args.length, 1);
  assert.equal(options.shell, false);
  assert.equal(options.stdio, "inherit");
});

test("strips only one leading BOM and one final LF like Pi, preserving other whitespace and an empty edit", async () => {
  const command = editor(String.raw`fs.writeFileSync(file, draft ? "\uFEFF\uFEFF  text \r\n\n" : "\uFEFF\n");`);
  const { signal } = new AbortController();
  assert.equal(await editInExternalEditor(draft, command, signal), "\uFEFF  text \r\n");
  assert.equal(await editInExternalEditor("", command, signal), "");
});

test("rejects malformed commands and missing executables", async () => {
  const { signal } = new AbortController();
  await assert.rejects(editInExternalEditor(draft, `${editor("")} 'unterminated`, signal));
  await assert.rejects(editInExternalEditor(draft, `"${join(root, "missing")}"`, signal));
});

test("a failed configured editor does not run a shell or fall back to VISUAL", async () => {
  vi.stubEnv("VISUAL", editor(""));
  const launch = vi.spyOn(childProcess, "spawn").mockImplementationOnce(() => {
    throw new Error("cannot launch wrapper");
  });
  await assert.rejects(editInExternalEditor(draft, "editor.cmd --wait", new AbortController().signal), /cannot launch/);
  assert.equal(launch.mock.calls.length, 1);
  const [command, args, options] = launch.mock.calls[0];
  assert.equal(command, "editor.cmd");
  assert.equal(args[0], "--wait");
  assert.equal(options.shell, false);
});

test("a failed write never launches an editor", async () => {
  const command = editor("");
  const launch = vi.spyOn(childProcess, "spawn");
  vi.spyOn(fs, "writeFile").mockRejectedValueOnce(new Error("disk full"));
  await assert.rejects(editInExternalEditor(draft, command, new AbortController().signal), /disk full/);
  assert.equal(launch.mock.calls.length, 0);
});

for (const [failure, script] of [
  ["nonzero exit after editing", 'fs.writeFileSync(file, "discard"); process.exitCode = 7;'],
  ["deleted draft", "fs.unlinkSync(file);"],
  ["directory in place of the draft", "fs.unlinkSync(file); fs.mkdirSync(file);"],
]) {
  test(`rejects a ${failure} and allows a fresh edit`, async () => {
    const { signal } = new AbortController();
    await assert.rejects(editInExternalEditor(draft, editor(script), signal));
    assert.equal(await editInExternalEditor(draft, editor(""), signal), draft);
  });
}

test.skipIf(process.platform === "win32")("does not follow a replacement symlink", async () => {
  const command = editor("fs.unlinkSync(file); fs.symlinkSync(__filename, file);");
  await assert.rejects(editInExternalEditor(draft, command, new AbortController().signal));
});

test("an already cancelled request creates no directory and launches no editor", async () => {
  const create = vi.spyOn(fs, "mkdtemp");
  const launch = vi.spyOn(childProcess, "spawn");
  await assert.rejects(editInExternalEditor(draft, editor(""), AbortSignal.abort()), { name: "AbortError" });
  assert.equal(create.mock.calls.length, 0);
  assert.equal(launch.mock.calls.length, 0);
});

test("cancellation during preparation removes the draft without launching the editor", async () => {
  const owner = new AbortController();
  const launch = vi.spyOn(childProcess, "spawn");
  const write = fs.writeFile;
  vi.spyOn(fs, "writeFile").mockImplementationOnce(async (...args) => {
    await write(...args);
    owner.abort();
  });
  await assert.rejects(editInExternalEditor(draft, editor(""), owner.signal), { name: "AbortError" });
  assert.equal(launch.mock.calls.length, 0);
});

test("late success after cancellation cannot replace a new edit", async () => {
  const child = new ChildProcess();
  const started = Promise.withResolvers<string>();
  vi.spyOn(childProcess, "spawn").mockImplementationOnce((_, args) => {
    started.resolve(args[0]);
    return child;
  });
  const kill = vi.spyOn(child, "kill").mockReturnValue(true);
  const owner = new AbortController();
  const cancelled = assert.rejects(editInExternalEditor("old", "synthetic", owner.signal), { name: "AbortError" });
  const oldFile = await started.promise;
  assert.equal(readFileSync(oldFile, "utf8"), "old");

  const command = editor("fs.writeFileSync(file, JSON.stringify({ draft, file }));");
  owner.abort();
  const next = editInExternalEditor("new", command, new AbortController().signal);
  writeFileSync(oldFile, "late");
  child.emit("close", 0, null);

  const [, result] = await Promise.all([cancelled, next]);
  assert.deepEqual(kill.mock.calls, [["SIGTERM"]]);
  const current = JSON.parse(result);
  assert.equal(current.draft, "new");
  assert.notEqual(current.file, oldFile);
});

test("cancellation terminates a running editor even when it ignores SIGTERM", async () => {
  const command = editor(`process.on("SIGTERM", () => {});
    setTimeout(() => process.exit(1), 3000);
    fs.writeFileSync(join(__dirname, "ready"), "ready");`);
  const launch = vi.spyOn(childProcess, "spawn");
  const owner = new AbortController();
  const cancelled = assert.rejects(editInExternalEditor(draft, command, owner.signal), { name: "AbortError" });
  await vi.waitFor(() => assert.ok(existsSync(join(root, "ready"))));
  const result = launch.mock.results[0];
  assert.equal(result.type, "return");
  const child = result.value;
  owner.abort();
  await cancelled;
  await vi.waitFor(() => assert.ok(child.exitCode !== null || child.signalCode !== null));
  if (process.platform !== "win32") assert.equal(child.signalCode, "SIGKILL");
});

test.for(["slow", "ignore"])("cancellation waits for a wrapper's terminal editor (%s SIGTERM)", async (mode) => {
  const program = join(root, "descendant.cjs");
  const heartbeat = join(root, "heartbeat");
  const closed = join(root, "closed");
  writeFileSync(
    program,
    `
    const fs = require('node:fs');
    const [file, heartbeat, closed, mode] = process.argv.slice(2);
    process.on('SIGTERM', () => {
      if (mode === 'slow') setTimeout(() => {
        fs.writeFileSync(closed, String(fs.existsSync(file)));
        process.exit(0);
      }, 50);
    });
    setInterval(() => {
      if (!fs.existsSync(__filename)) process.exit(0);
      fs.appendFileSync(heartbeat, '.');
    }, 10);
    setTimeout(() => process.exit(1), 3000);
  `,
  );
  const command = editor(`require('node:child_process').spawn(process.execPath,
    [args[0], file, ...args.slice(1)], { stdio: 'inherit' });`);
  const owner = new AbortController();
  const cancelled = assert.rejects(
    editInExternalEditor(draft, `${command} "${program}" "${heartbeat}" "${closed}" ${mode}`, owner.signal),
    { name: "AbortError" },
  );
  await vi.waitFor(() => assert.ok(existsSync(heartbeat)));
  owner.abort();
  await cancelled;
  const last = readFileSync(heartbeat, "utf8");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(readFileSync(heartbeat, "utf8"), last);
  if (process.platform !== "win32" && mode === "slow") assert.equal(readFileSync(closed, "utf8"), "true");
});

test("cancellation releases a child that never reports exit and ignores its late close", async () => {
  const child = new ChildProcess();
  const launch = vi.spyOn(childProcess, "spawn").mockReturnValue(child);
  const kill = vi.spyOn(child, "kill").mockReturnValue(false);
  const unref = vi.spyOn(child, "unref");
  const owner = new AbortController();
  const cancelled = assert.rejects(editInExternalEditor(draft, "synthetic", owner.signal), { name: "AbortError" });
  await vi.waitFor(() => assert.equal(launch.mock.calls.length, 1));
  owner.abort();
  await cancelled;
  assert.deepEqual(kill.mock.calls, [["SIGTERM"], ["SIGKILL"]]);
  assert.equal(unref.mock.calls.length, 1);
  assert.deepEqual(readdirSync(drafts), []);
  child.emit("close", 0, null);
});
