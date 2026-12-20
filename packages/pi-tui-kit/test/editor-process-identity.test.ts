import assert from "node:assert/strict";
import childProcess, { ChildProcess } from "node:child_process";
import fs from "node:fs";
import { test, vi } from "vitest";
import { editInExternalEditor } from "../src/external-editor.js";

const table = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => {
  const actual = await original<typeof import("node:child_process")>();
  const { promisify } = await import("node:util");
  const execFile = Object.assign(vi.fn(), { [promisify.custom]: table });
  return { ...actual, default: { ...actual, execFile, spawn: vi.fn() } };
});

test.skipIf(process.platform === "win32").for(["reused", "unreadable", "refresh failed"])(
  "does not signal an editor descendant with an unverified identity: %s",
  async (scenario) => {
    const owner = new AbortController();
    const wrapper = new ChildProcess();
    const parent = 2000000000;
    const pid = parent + 1;
    Object.defineProperty(wrapper, "pid", { value: parent });
    vi.mocked(childProcess.spawn).mockReset().mockReturnValue(wrapper);
    const signal = vi.spyOn(process, "kill").mockReturnValue(true);
    const kill = vi.spyOn(wrapper, "kill").mockImplementation(() => {
      wrapper.emit("close", null, "SIGTERM");
      return true;
    });
    const row = `${pid} ${parent} S Mon Dec 21 00:00:00 2026`;
    table.mockReset().mockResolvedValueOnce({ stdout: row });
    if (scenario === "refresh failed") table.mockRejectedValue(new Error("ps failed"));
    else table.mockResolvedValue({ stdout: "" });
    let reads = 0;
    const identity = () => {
      if (scenario === "unreadable") throw new Error("process disappeared");
      return scenario === "reused" && ++reads > 1 ? "2" : "1";
    };
    const read = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation((path, options) => {
      if (path === `/proc/${pid}/stat`) return `${pid} (editor) S ${parent} ${"0 ".repeat(17)}${identity()}`;
      return read(path, options);
    });
    vi.spyOn(childProcess, "execFileSync").mockImplementation(() =>
      scenario === "reused" ? row.replace("2026", "2027") : identity() && row,
    );
    const result = assert.rejects(editInExternalEditor("draft", "synthetic", owner.signal), { name: "AbortError" });
    await vi.waitFor(() => assert.ok(vi.mocked(childProcess.spawn).mock.calls.length));
    owner.abort();
    await result;
    assert.deepEqual(signal.mock.calls, scenario === "refresh failed" ? [[pid, "SIGTERM"]] : []);
    assert.equal(kill.mock.calls.length, 1);
  },
);
