import assert from "node:assert/strict";
import { type ChildProcessWithoutNullStreams, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, realpath, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { FleetController, type FleetControllerDependencies } from "../src/fleet-controller.js";
import { createPiLauncher } from "../src/launcher.js";
import type { FleetMessage } from "../src/protocol.js";
import { MAX_UNIX_SOCKET_PATH_BYTES } from "../src/runtime-directory.js";
import { FleetTransport } from "../src/transport.js";
import { ZmxAdapter } from "../src/zmx.js";

const posixTest = process.platform === "win32" ? test.skip : test;

posixTest.each(["tmux", "zmx"] as const)("fake %s launches and controls a real Fleet child", async (terminal) => {
  const fixturePath = compiledFixture("launch-child-fixture.js");
  const scratch = tmpdir();
  const sampleSocket = join(scratch, "fleet XXXXXX", "x".repeat(32), `${"x".repeat(24)}.sock`);
  const shortScratch = Buffer.byteLength(sampleSocket) <= MAX_UNIX_SOCKET_PATH_BYTES ? scratch : "/tmp";
  const runtimeBase = await mkdtemp(join(shortScratch, "fleet "));
  const childCwd = await mkdtemp(join(runtimeBase, "child's work tree "));
  const canonicalChildCwd = await realpath(childCwd);
  const profile = await mkdtemp(join(runtimeBase, "agent's profile "));
  const name = "Child Integration";
  const task = "Run integration task";
  const environment = { HOME: childCwd, PATH: "/usr/bin:/bin", ZMX_DIR: runtimeBase };
  const childEvents: Record<string, unknown>[] = [];
  let child: ChildProcessWithoutNullStreams | undefined;
  let launcherPath = "";
  let messageId = 0;
  const spawnChild = async (command: string, cwd: string, variables: NodeJS.ProcessEnv) => {
    assert.equal(child, undefined);
    assert.equal(cwd, canonicalChildCwd);
    assert.equal(command, launcherPath);
    assert.equal((await stat(command)).mode & 0o777, 0o700);
    child = spawn(command, [], {
      // Simulate a login shell that switched to HOME before executing the launcher.
      cwd: terminal === "zmx" ? runtimeBase : cwd,
      env: { ...environment, ...variables, PI_FLEET_TEST_BASE: runtimeBase },
      stdio: ["pipe", "pipe", "pipe"],
    });
    createInterface({ input: child.stdout }).on("line", (line) => childEvents.push(JSON.parse(line)));
    await once(child, "spawn");
  };

  const cliArgs: string[] = [];
  const privateValues = [name, task];
  let listed = false;
  let zmxName: string | undefined;
  const deps: FleetControllerDependencies = {
    createTransport: (options) => new FleetTransport(options),
    createTmux: () => ({
      assertAvailable: async () => "3.4",
      spawnSplit: async (options) => {
        await spawnChild(options.launcherCommand, options.cwd, options.environment);
        return { terminalId: "fake-pane", version: "3.4" };
      },
    }),
    createZmx: () =>
      new ZmxAdapter({
        environment,
        execute: async (command, args, { cwd }) => {
          cliArgs.push(command, ...args);
          assert.ok(command === "zmx" || args.includes("zmx"));
          if (args.at(-1) === "version") return { stdout: "zmx\t\t1.0.2\n", code: 0, killed: false };
          if (args.at(-2) === "list" && args.at(-1) === "--short") {
            listed = true;
            return { stdout: "", code: 0, killed: false };
          }
          const [action, session, flag, launcher] = args.slice(-4);
          assert.equal(action, "run");
          assert.ok(listed);
          assert.ok(session);
          assert.equal(flag, "-d");
          assert.ok(cwd);
          zmxName = session;
          // Only the private launcher can supply the detached child's Fleet envelope.
          await spawnChild(launcher, cwd, { ZMX_SESSION: session });
          return { stdout: "", code: 0, killed: false };
        },
      }),
    createGhostty: () => assert.fail("unexpected Ghostty launch"),
    createZellij: () => assert.fail("unexpected Zellij launch"),
    createHerdr: () => assert.fail("unexpected Herdr launch"),
    createRex: () => assert.fail("unexpected Rex launch"),
    resolveInvocation: (args) => ({
      command: process.execPath,
      args: [fixturePath, ...args],
      environment: { PI_CODING_AGENT_DIR: profile },
    }),
    createLauncher: async (invocation, directory, embedded, cwd) => {
      if (terminal === "zmx") {
        assert.ok(embedded);
        privateValues.push(
          embedded.PI_FLEET_INVITE,
          embedded.PI_FLEET_KICKOFF_CAPABILITY,
          embedded.PI_FLEET_SHUTDOWN_KEY,
        );
      }
      const launcher = await createPiLauncher(invocation, directory, embedded, cwd);
      launcherPath = launcher.path;
      return launcher;
    },
    realpath,
    isDirectory: async (value) => (await stat(value)).isDirectory(),
    now: Date.now,
    randomId: (prefix) => (prefix === "msg" ? `msg_integration${++messageId}` : `${prefix}_integration1234`),
    sleep: (milliseconds, signal) => sleep(milliseconds, undefined, { signal }),
    launchTimeoutMs: 5_000,
    environment: { ...environment, TMUX: "/tmp/tmux-1000/default,1234,0", TMUX_PANE: "%7" },
    runtimeBaseDirectory: runtimeBase,
  };
  const mock = createMockPi();
  let controller = new FleetController(mock.pi, deps);
  const model = { provider: "fixture", id: "test-model" };
  const { ctx } = createMockContext({ mode: "tui", model, thinkingLevel: "high" });
  try {
    await controller.sessionStart({ reason: "startup" }, ctx);
    const result = await controller.spawn(ctx, {
      ...(terminal === "zmx" ? { terminal } : {}),
      cwd: childCwd,
      name,
      task,
    });
    assert.ok(child);
    assert.equal(result.sessionId, "child-process");
    assert.equal(result.cwd, canonicalChildCwd);
    assert.equal(result.terminal, terminal);
    assert.equal(result.terminalVersion, terminal === "zmx" ? "1.0.2" : "3.4");
    assert.equal(result.terminalId, terminal === "zmx" ? zmxName : "fake-pane");
    assert.notEqual(result.terminalId, result.sessionId);
    assert.equal(result.kickoffAccepted, true);
    assert.equal(existsSync(launcherPath), false);
    for (const value of privateValues) assert.ok(!cliArgs.some((arg) => arg.includes(value)));
    assert.deepEqual(await waitForChildEvent(childEvents, "ready"), {
      type: "ready",
      cwd: canonicalChildCwd,
      launchId: "launch_integration1234",
      model: { ...model, thinkingLevel: "high" },
      profile,
      environmentConsumed: true,
    });

    const targetSessionId = result.sessionId;
    const { peers } = await controller.snapshot();
    assert.equal(peers.length, 1);
    assert.partialDeepStrictEqual(peers[0], {
      sessionId: targetSessionId,
      name,
      cwd: canonicalChildCwd,
      pid: child.pid,
      acceptsRequests: false,
      idle: false,
    });
    await assert.rejects(controller.wait(ctx, targetSessionId, 100), /timed out/u);
    const cancel = new AbortController();
    const cancelled = controller.wait(ctx, targetSessionId, 5_000, cancel.signal);
    cancel.abort();
    await assert.rejects(cancelled, { name: "AbortError" });
    const waiting = controller.wait(ctx, targetSessionId, 3_000);
    child.stdin.write("idle\n");
    await waiting;
    assert.equal((await controller.snapshot()).peers[0]?.idle, true);

    const notice = await controller.send(ctx, { targetSessionId, mode: "notify", text: "Heads up" });
    assert.equal(notice.acknowledgement.accepted, true);
    const denied = await controller.send(ctx, { targetSessionId, mode: "request", text: "Not allowed" });
    assert.equal(denied.acknowledgement.accepted, false);
    assert.equal(denied.acknowledgement.code, "requests_disabled");
    assert.equal((await controller.snapshot()).peers[0]?.idle, true);

    child.stdin.write("allow-requests\n");
    await waitForChildEvent(childEvents, "requests-enabled");
    const allowed = await controller.send(ctx, { targetSessionId, mode: "request", text: "Check progress" });
    assert.equal(allowed.acknowledgement.accepted, true);
    assert.equal(mock.sentMessages.length, 1);
    const reply = {
      mode: "reply",
      fromSessionId: targetSessionId,
      replyTo: allowed.message.id,
      text: "Request complete",
    };
    assert.partialDeepStrictEqual(mock.sentMessages[0], {
      message: { details: { message: reply } },
      options: { triggerTurn: false },
    });

    await controller.sessionShutdown({ reason: "reload" }, ctx);
    controller = new FleetController(mock.pi, deps);
    await controller.sessionStart({ reason: "reload" }, ctx);
    assert.partialDeepStrictEqual((await controller.snapshot()).peers[0], {
      sessionId: targetSessionId,
      pid: child.pid,
      acceptsRequests: true,
      idle: false,
    });
    await assert.rejects(controller.kill(ctx, result.terminalId), /only stop a child/u);
    const closed = once(child, "close");
    await controller.kill(ctx, targetSessionId);
    assert.equal((await closed)[0], 0);
    await assert.rejects(controller.wait(ctx, targetSessionId), /unavailable/u);

    const messages = childEvents
      .filter((event) => event.type === "message")
      .map((event) => event.message as FleetMessage);
    assert.deepEqual(
      messages.map(({ mode, text }) => [mode, text]),
      [
        ["kickoff", task],
        ["notify", "Heads up"],
        ["request", "Check progress"],
      ],
    );
    assert.doesNotMatch(JSON.stringify(childEvents), /pifleet:v1|kickoff_integration1234/u);
  } finally {
    await controller.sessionShutdown({ reason: "quit" }, ctx);
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = once(child, "close");
      const timer = setTimeout(() => child?.kill("SIGKILL"), 2_000);
      child.stdin.end("stop\n");
      await closed;
      clearTimeout(timer);
    }
    const remaining = await findEndpointFiles(runtimeBase);
    await rm(runtimeBase, { recursive: true, force: true });
    assert.deepEqual(remaining, []);
  }
});

async function waitForChildEvent(events: Record<string, unknown>[], type: string) {
  const deadline = Date.now() + 2_000;
  while (Date.now() < deadline) {
    const event = events.find((item) => item.type === type);
    if (event) return event;
    await sleep(10);
  }
  assert.fail(`Timed out waiting for child event: ${type}`);
}

function compiledFixture(name: string): string {
  const testHarnessPath = join(process.cwd(), "node_modules/.cache/pi-extensions-test/packages/pi-fleet/test", name);
  if (existsSync(testHarnessPath)) return testHarnessPath;
  execFileSync(
    process.execPath,
    [join(process.cwd(), "node_modules/typescript/bin/tsc"), "-p", "packages/pi-fleet/tsconfig.process-smoke.json"],
    { stdio: "pipe" },
  );
  return join(process.cwd(), "node_modules/.cache/pi-fleet-process/test", name);
}

async function findEndpointFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    for (const nested of await readdir(join(root, entry.name))) {
      if (nested.endsWith(".json") || nested.endsWith(".sock")) files.push(nested);
    }
  }
  return files.sort();
}
