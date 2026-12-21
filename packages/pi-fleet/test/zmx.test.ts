import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { createDefaultTerminalPort, diagnoseTerminal } from "../src/terminals/factory.js";
import { ZmxAdapter, ZmxLaunchError } from "../src/terminals/zmx.js";

vi.mock("node:crypto", { spy: true });

const options = {
  cwd: "/tmp/child's work",
  launcherCommand: "/private/runtime ' folder/launch.sh",
  environment: {},
  isCurrent: () => true,
};
const version = "zmx\t\t1.0.2\nghostty_vt\tghostty-1.4.1-dev\nsocket_dir\t/private/canary\n";
const clean = ["-u", "ZMX_SESSION_PREFIX", "-u", "ZMX_SESSION", "zmx"];
const ok = { stdout: "", code: 0, killed: false };
const signal = new AbortController().signal;

test("preflight uses only the zmx version row, without creating or inspecting sessions", async () => {
  const environment = { ZMX_SESSION: "outer" };
  const execute = vi.fn(async () => ({ ...ok, stdout: version }));
  const adapter = new ZmxAdapter({ execute, environment });
  assert.deepEqual(await diagnoseTerminal(() => adapter, "auto", undefined, environment, "linux", signal), {
    source: "auto",
    backend: "zmx",
    status: "available",
    version: "1.0.2",
  });
  assert.deepEqual(execute.mock.calls, [["env", [...clean, "version"], { timeoutMs: 5000, signal, cwd: undefined }]]);
});

test.for([
  { stdout: "zmx 1.0.1", reason: "version_too_old" },
  { stdout: "zmx 0.8.7", reason: "version_too_old" },
  { stdout: "zmx 1.0.2-rc.1", reason: "invalid_version" },
  { stdout: "ghostty_vt\t1.4.1\nsocket_dir\t/canary", reason: "invalid_version" },
  { stdout: version, truncated: true, reason: "output_limit" },
  { stdout: version, killed: true, reason: "command_failed" },
  { stdout: version, code: 127, reason: "command_failed" },
])("strict zmx diagnosis rejects $reason without exposing CLI output", async ({ reason, ...result }) => {
  const adapter = new ZmxAdapter({ environment: {}, execute: async () => ({ ...ok, ...result }) });
  assert.deepEqual(await diagnoseTerminal(() => adapter, "tmux", "zmx", {}, "linux", signal), {
    source: "override",
    backend: "zmx",
    status: "unavailable",
    reason,
  });
});

test("default launch bounds all commands, passes cwd and does not inherit the outer target or double the prefix", async ({
  onTestFinished,
}) => {
  vi.stubEnv("ZMX_SESSION_PREFIX", "team-");
  vi.stubEnv("ZMX_SESSION", "team-parent");
  vi.stubEnv("ZMX_DIR", "/private/custom-sockets");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  const exec = vi.fn<ExtensionAPI["exec"]>(async (_command, args) => ({
    ...ok,
    stderr: "",
    truncated: false,
    stdout: args.includes("version") ? version : "team-parent\n",
  }));
  const launch = async () => {
    const port = createDefaultTerminalPort({ exec } as unknown as ExtensionAPI, "zmx");
    await port.assertAvailable(signal);
    return port.spawnDetached({ ...options, signal });
  };
  const sessions = await Promise.all([launch(), launch()]);
  assert.notEqual(sessions[0].terminalId, sessions[1].terminalId);
  const limits = { timeout: 5000, maxBuffer: 16 * 1024, signal };
  assert.equal(exec.mock.calls.length, 6);
  for (const { terminalId, version } of sessions) {
    assert.equal(version, "1.0.2");
    assert.match(terminalId, /^team-pifleet-[a-f0-9]{24}$/u);
    assert.deepEqual(
      exec.mock.calls.find(([, args]) => args.includes(terminalId)),
      ["env", [...clean, "run", terminalId, "-d", options.launcherCommand], { ...limits, cwd: options.cwd }],
    );
  }
  const lists = exec.mock.calls.filter(([, args]) => args.includes("list"));
  assert.deepEqual(lists, Array(2).fill(["env", [...clean, "list", "--short"], { ...limits, cwd: options.cwd }]));
  assert.equal(process.env.ZMX_SESSION, "team-parent");
});

test("invalid launch inputs and ambiguous socket paths never reach zmx", async () => {
  const execute = vi.fn(async () => ok);
  for (const environment of [
    { ZMX_DIR: "relative" },
    { ZMX_SESSION_PREFIX: "-option" },
    { ZMX_SESSION_PREFIX: "x;pwd" },
    { ZMX_SESSION_PREFIX: "x".repeat(33) },
  ]) {
    await assert.rejects(new ZmxAdapter({ execute, environment }).assertAvailable(), {
      terminalCheckFailure: "invalid_terminal_context",
    });
  }
  const adapter = new ZmxAdapter({ execute, environment: {} });
  for (const invalid of [
    { cwd: "relative" },
    { launcherCommand: "/tmp/x\ny" },
    { environment: { PI_FLEET_INVITE: "private" } },
  ]) {
    await assert.rejects(adapter.spawnDetached({ ...options, ...invalid }), { splitCreated: false });
  }
  assert.equal(execute.mock.calls.length, 0);
});

test("an existing full name, incomplete list, stale owner or cancellation prevents submission", async () => {
  for (const scenario of ["collision", "incomplete", "truncated", "failed", "cancel", "stale"]) {
    const controller = new AbortController();
    vi.mocked(randomBytes).mockImplementationOnce(() => Buffer.alloc(12));
    const execute = vi.fn(async (_command: string, args: string[]) => {
      if (args.includes("version")) return { ...ok, stdout: version };
      if (scenario === "cancel") controller.abort();
      return {
        ...ok,
        stdout:
          scenario === "collision"
            ? `other\npre-pifleet-${"0".repeat(24)}\n`
            : scenario === "incomplete"
              ? "pre-pif"
              : "",
        truncated: scenario === "truncated",
        code: scenario === "failed" ? 1 : 0,
      };
    });
    const adapter = new ZmxAdapter({ execute, environment: { ZMX_SESSION_PREFIX: "pre-" } });
    await assert.rejects(
      adapter.spawnDetached({ ...options, signal: controller.signal, isCurrent: () => scenario !== "stale" }),
      scenario === "cancel" ? { name: "AbortError" } : { splitCreated: false },
    );
    assert.deepEqual(
      execute.mock.calls.map(([, args]) => args[clean.length]),
      ["version", "list"],
    );
  }
});

test.each(["failed", "timeout", "truncated", "exception", "cancel", "stale"])(
  "%s after submission preserves a safe recovery target without retry or kill",
  async (scenario) => {
    const controller = new AbortController();
    let current = true;
    const execute = vi.fn(async (_command: string, args: string[]) => {
      if (args.includes("version")) return { ...ok, stdout: version };
      if (args.includes("list")) return ok;
      if (scenario === "exception") throw new Error("canary");
      if (scenario === "cancel") controller.abort();
      current = scenario !== "stale";
      return {
        ...ok,
        code: scenario === "failed" ? 1 : 0,
        killed: scenario === "timeout",
        truncated: scenario === "truncated",
        stdout: "canary",
      };
    });
    const adapter = new ZmxAdapter({ execute, environment: {} });
    await assert.rejects(
      adapter.spawnDetached({ ...options, signal: controller.signal, isCurrent: () => current }),
      (error: unknown) => {
        assert.ok(error instanceof ZmxLaunchError && error.splitCreated);
        assert.equal(error.terminalId, execute.mock.calls[2][1][clean.length + 1]);
        assert.match(error.message, /zmx list --short.*zmx attach pifleet-/u);
        assert.doesNotMatch(error.message, /canary/u);
        return true;
      },
    );
    assert.equal(execute.mock.calls.length, 3);
  },
);
