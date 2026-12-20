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

const cases = [
  ["reused", false],
  ["unreadable", false],
  ["unchanged", true],
  ["reused", true],
  ["unreadable", true],
] as const;

test.skipIf(process.platform === "win32").for(cases)(
  "checks editor identity before each signal: %s, refresh failed: %s",
  async ([scenario, refreshFailed]) => {
    const owner = new AbortController();
    const wrapper = new ChildProcess();
    const parent = 2000000000;
    const pid = parent + 1;
    Object.defineProperty(wrapper, "pid", { value: parent });
    vi.mocked(childProcess.spawn).mockReset().mockReturnValue(wrapper);
    const signal = vi.spyOn(process, "kill").mockReturnValue(true);
    const kill = vi.spyOn(wrapper, "kill").mockImplementation(() => {
      Object.defineProperty(wrapper, "signalCode", { value: "SIGTERM" });
      wrapper.emit("close", null, "SIGTERM");
      return true;
    });
    const row = `${pid} ${parent} S Mon Dec 21 00:00:00 2026`;
    table.mockReset().mockResolvedValueOnce({ stdout: row });
    if (refreshFailed) table.mockRejectedValue(new Error("ps failed"));
    else table.mockResolvedValue({ stdout: "" });
    let discovered = process.platform !== "linux";
    const identity = () => {
      if (!discovered || (refreshFailed && table.mock.calls.length === 1)) {
        discovered = true;
        return "1";
      }
      if (scenario === "unreadable") throw new Error("process disappeared");
      return scenario === "reused" ? "2" : "1";
    };
    const read = fs.readFileSync;
    vi.spyOn(fs, "readFileSync").mockImplementation((path, options) => {
      if (path === `/proc/${pid}/stat`) return `${pid} (editor) S ${parent} ${"0 ".repeat(17)}${identity()}`;
      return read(path, options);
    });
    vi.spyOn(childProcess, "execFileSync").mockImplementation(() =>
      identity() === "2" ? row.replace("2026", "2027") : row,
    );
    const result = assert.rejects(editInExternalEditor("draft", "synthetic", owner.signal), { name: "AbortError" });
    await vi.waitFor(() => assert.ok(vi.mocked(childProcess.spawn).mock.calls.length));
    owner.abort();
    await result;
    if (refreshFailed) assert.ok(table.mock.calls.length > 1);
    const expected = refreshFailed ? [[pid, "SIGTERM"]] : [];
    if (scenario === "unchanged") expected.push([pid, "SIGKILL"]);
    assert.deepEqual(signal.mock.calls, expected);
    assert.deepEqual(kill.mock.calls, [["SIGTERM"]]);
  },
);
