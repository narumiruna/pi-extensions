import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { diagnoseTerminal } from "../src/terminals/factory.js";
import { RexAdapter } from "../src/terminals/rex.js";
import { TmuxAdapter } from "../src/terminals/tmux.js";

function noPort(): never {
  return assert.fail("no terminal process should run");
}

const signal = new AbortController().signal;

test("Ghostty checks its context but does not probe Automation", async () => {
  assert.deepEqual(await diagnoseTerminal(noPort, "auto", undefined, { TERM_PROGRAM: "ghostty" }, "darwin", signal), {
    source: "auto",
    backend: "ghostty",
    status: "not_checked",
    reason: "automation_not_checked",
  });
  assert.deepEqual(await diagnoseTerminal(noPort, "auto", undefined, { TERM_PROGRAM: "ghostty" }, "linux", signal), {
    source: "auto",
    backend: "ghostty",
    status: "unavailable",
    reason: "unsupported_platform",
  });
  assert.deepEqual(await diagnoseTerminal(noPort, "ghostty", undefined, {}, "darwin", signal), {
    source: "configured",
    backend: "ghostty",
    status: "unavailable",
    reason: "invalid_terminal_context",
  });
  assert.deepEqual(await diagnoseTerminal(noPort, "auto", undefined, {}, "linux", signal), {
    source: "auto",
    status: "unavailable",
    reason: "not_detected",
  });
});

test.for([
  { stdout: "tmux 3.4-canary-output", expected: { status: "available", version: "3.4" } },
  { stdout: "tmux next-3.9", expected: { status: "available", version: "3.9" } },
  { stdout: "tmux 3.1", expected: { status: "unavailable", reason: "version_too_old" } },
  { stdout: "canary-output", expected: { status: "unavailable", reason: "invalid_version" } },
  { stdout: "canary-output", code: 1, expected: { status: "unavailable", reason: "command_failed" } },
  { stdout: "canary-output", truncated: true, expected: { status: "unavailable", reason: "output_limit" } },
])("tmux returns safe preflight status $expected without fallback", async ({ stdout, code, truncated, expected }) => {
  const execute = vi.fn(async () => ({
    code: code ?? 0,
    killed: false,
    stdout,
    stderr: "canary-output",
    truncated: !!truncated,
  }));
  const makePort = vi.fn(() => new TmuxAdapter({ execute, tmuxEnvironment: "test", tmuxPane: "%1" }));
  assert.deepEqual(await diagnoseTerminal(makePort, "ghostty", "tmux", {}, "linux", signal), {
    source: "override",
    backend: "tmux",
    ...expected,
  });
  assert.deepEqual(makePort.mock.calls, [["tmux"]]);
  assert.deepEqual(execute.mock.calls, [["tmux", ["-V"], { timeoutMs: 5000, signal }]]);
});

test("diagnosis only strips the tmux next prefix for tmux", async () => {
  const port = {
    assertAvailable: async () => "next-3.9",
    spawnSplit: noPort,
  };
  assert.deepEqual(await diagnoseTerminal(() => port, "herdr", undefined, {}, "linux", signal), {
    source: "configured",
    backend: "herdr",
    status: "unavailable",
    reason: "invalid_version",
  });
});

test("diagnosis propagates cancellation before and after a probe", async () => {
  const controller = new AbortController();
  const createPort = vi.fn(() => ({
    async assertAvailable(received?: AbortSignal) {
      assert.equal(received, controller.signal);
      controller.abort();
      return "1.0.0";
    },
    spawnSplit: noPort,
  }));
  const diagnose = () => diagnoseTerminal(createPort, "zellij", undefined, {}, "linux", controller.signal);
  await assert.rejects(diagnose(), { name: "AbortError" });
  await assert.rejects(diagnose(), { name: "AbortError" });
  assert.equal(createPort.mock.calls.length, 1);
});

test("Rex diagnoses the current local pane without auto-start or split", async () => {
  const environment = {
    REX_BLOCK: "block:12345678-1234-1234-1234-123456789012",
    REX_BIN_DIR: "/fixture/canary-bin",
    REX_SERVER: "unix:///fixture/canary.sock",
  };
  const execute = vi.fn(async (_binary: string, args: string[]) => ({
    code: 0,
    killed: false,
    stdout: JSON.stringify(
      args.includes("version")
        ? { rex_version: "1.0.1+canary" }
        : {
            rex_version: "1.0.1+canary",
            endpoint: environment.REX_SERVER,
            principal: { transport: "unix", uid: 1000 },
            session_id: "session:abcdef01-1234-1234-1234-123456789012",
            block_id: environment.REX_BLOCK,
          },
    ),
  }));
  const makePort = vi.fn(() => new RexAdapter({ execute, platform: "linux", uid: 1000, environment }));
  assert.deepEqual(await diagnoseTerminal(makePort, "auto", undefined, environment, "linux", signal), {
    source: "auto",
    backend: "rex",
    status: "available",
    version: "1.0.1",
  });
  assert.deepEqual(makePort.mock.calls, [["rex"]]);
  assert.deepEqual(execute.mock.calls, [
    [
      "/fixture/canary-bin/rex",
      ["--autostart=false", "--timeout=3s", "version", "--json"],
      { timeoutMs: 5000, signal },
    ],
    [
      "/fixture/canary-bin/rex",
      ["--autostart=false", "--timeout=3s", "--server", environment.REX_SERVER, "whoami", "--json"],
      { timeoutMs: 5000, signal },
    ],
  ]);
});
