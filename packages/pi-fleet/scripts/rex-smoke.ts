import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { lstat, mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { launchEnvelopeEnvironment } from "../src/children/envelope.js";
import { createPiLauncher, type PiLauncher } from "../src/children/launcher.js";
import {
  createGroup,
  DEFAULT_MESSAGE_TTL_MS,
  FLEET_PROTOCOL_VERSION,
  type FleetMessage,
  formatInvite,
} from "../src/peers/protocol/index.js";
import { FleetTransport } from "../src/peers/transport.js";
import { REX_BLOCK_ID } from "../src/terminals/registry.js";
import { RexAdapter } from "../src/terminals/rex.js";

const coordinateMode = process.argv[2] === "--coordinate";
try {
  if (coordinateMode) {
    const result = await coordinate(process.argv[3], process.argv[4]);
    console.log(JSON.stringify({ type: "result", result }));
  } else {
    console.log(JSON.stringify(await smoke(process.argv.slice(2))));
  }
} catch (error) {
  const message = error instanceof Error ? error.message : "unknown error";
  if (coordinateMode) console.log(JSON.stringify({ type: "error", message }));
  else console.error(`Rex smoke failed: ${message}`);
  process.exitCode = 1;
}

async function smoke(args: string[]) {
  assert(args.length === 1 && isAbsolute(args[0]), "Usage: npm run smoke:pi-fleet:rex -- /absolute/path/to/rex");
  assert(process.platform === "linux" || process.platform === "darwin", "Rex smoke requires Linux or macOS");
  const binary = await realpath(args[0]);
  // Use a short, private path that fits the Unix socket limit, including for Fleet endpoints.
  const scratch = await mkdtemp(join(await realpath("/tmp"), "fleet-rex-"));
  const controller = new AbortController();
  const abort = () => controller.abort();
  process.on("SIGINT", abort);
  process.on("SIGTERM", abort);
  try {
    const directories = {
      HOME: join(scratch, "home"),
      XDG_CONFIG_HOME: join(scratch, "config"),
      XDG_DATA_HOME: join(scratch, "data"),
      XDG_CACHE_HOME: join(scratch, "cache"),
      XDG_RUNTIME_DIR: join(scratch, "runtime"),
      XDG_STATE_HOME: join(scratch, "state"),
      TMPDIR: join(scratch, "tmp"),
    };
    await Promise.all(Object.values(directories).map((path) => mkdir(path, { mode: 0o700 })));
    // Do not inherit Rex targets, Pi settings, credentials, or shell startup variables.
    const env = { ...directories, PATH: "/usr/bin:/bin", LANG: "C" };
    const socketPath = join(scratch, "rex.sock");
    const endpoint = `unix://${socketPath}`;
    const rex = rexCommand(binary, endpoint, env, controller.signal);
    const server = spawn(
      binary,
      [
        "--autostart=false",
        "server",
        "run",
        "--listen",
        endpoint,
        "--socket-mode=0600",
        "--state-dir",
        env.XDG_STATE_HOME,
        "--restore=false",
      ],
      { cwd: scratch, env, stdio: "ignore" },
    );
    // Even if spawn emits an error, wait for close before deleting the private paths.
    server.on("error", () => undefined);
    const exited = new Promise<number | null>((resolve) => server.once("close", resolve));
    let exitCode: number | null;
    let result: Awaited<ReturnType<typeof coordinate>>;
    try {
      await waitFor(
        () => {
          assert(
            server.pid && server.exitCode === null && server.signalCode === null,
            "Rex server exited during startup",
          );
          return existsSync(socketPath) ? true : undefined;
        },
        "Rex server did not create its Unix socket",
        controller.signal,
      );
      const status: {
        pid: number;
        session_count: number;
        listeners: { endpoint: string; transport: string }[];
        you: { uid: number; transport: string };
      } = JSON.parse(await rex(["server", "status", "--json"]));
      assert.equal(status.pid, server.pid, "Rex did not report the private server PID");
      assert.equal(status.session_count, 0, "Rex started with restored sessions");
      assert.equal(status.listeners.length, 1, "Rex started with more than one listener");
      assert.equal(status.listeners[0].endpoint, endpoint, "Rex did not listen on the private socket");
      assert.equal(status.listeners[0].transport, "unix", "Rex did not use Unix transport");
      assert.equal(status.you.transport, "unix", "Rex did not authenticate via Unix transport");
      assert.equal(status.you.uid, process.getuid?.(), "Rex did not authenticate the current user");
      await assertPrivateSocket(socketPath);

      const created: { initial_windows: { block_ids: string[] }[] } = JSON.parse(
        await rex([
          "new",
          "pi-fleet-smoke",
          "--json",
          "--cwd",
          scratch,
          "--shell=none",
          "--keep-open",
          // The socket address is not a secret. Rex supplies REX_BLOCK and REX_BIN_DIR itself.
          `--env=REX_SERVER=${endpoint}`,
          "--",
          process.execPath,
          fileURLToPath(import.meta.url),
          "--coordinate",
          scratch,
          binary,
        ]),
      );
      const anchor = created.initial_windows[0]?.block_ids[0];
      assert(anchor && REX_BLOCK_ID.test(anchor), "Rex did not return the initial anchor block");
      const waitError = await rex(["wait", "--for=45s", anchor], 50_000).then(
        () => undefined,
        (error: unknown) => error,
      );
      const reports = await capture<{ type: "result"; result: typeof result } | { type: "error"; message: string }>(
        rex,
        anchor,
      );
      const [report] = reports;
      if (report?.type === "error") throw new Error(report.message);
      if (waitError) throw waitError;
      assert(reports.length === 1 && report?.type === "result", "Rex coordinator did not report success");
      result = report.result;
      assert.equal(result.anchorId, anchor, "Coordinator did not use the initial Rex block as its anchor");
    } finally {
      if (server.exitCode === null && server.signalCode === null) server.kill("SIGTERM");
      const stopped = await Promise.race([exited, delay(5_000, undefined, { ref: false })]);
      if (stopped === undefined) {
        if (server.exitCode === null && server.signalCode === null) server.kill("SIGKILL");
        await exited;
      }
      exitCode = stopped ?? null;
    }
    assert.equal(exitCode, 0, "Rex server did not exit cleanly");
    await assert.rejects(lstat(socketPath), { code: "ENOENT" }, "Rex server socket was not removed");
    return { ...result, rexServerStopped: true, rexSocketRemoved: true };
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
    await rm(scratch, { recursive: true, force: true });
  }
}

async function coordinate(scratch: string, binary: string) {
  const socketPath = join(scratch, "rex.sock");
  const endpoint = `unix://${socketPath}`;
  assert(
    scratch === process.cwd() &&
      dirname(scratch) === (await realpath("/tmp")) &&
      basename(scratch).startsWith("fleet-rex-") &&
      process.env.HOME === join(scratch, "home") &&
      process.env.REX_SERVER === endpoint,
    "Rex coordinator is not running in the isolated smoke pane",
  );
  await assertPrivateSocket(socketPath);
  const anchorId = process.env.REX_BLOCK;
  assert(anchorId && REX_BLOCK_ID.test(anchorId), "Rex did not supply REX_BLOCK to the coordinator");
  assert(process.env.REX_BIN_DIR && isAbsolute(process.env.REX_BIN_DIR), "Rex did not supply an absolute REX_BIN_DIR");
  assert.equal(
    await realpath(join(process.env.REX_BIN_DIR, "rex")),
    binary,
    "REX_BIN_DIR points to another Rex binary",
  );
  const adapter = new RexAdapter({ execute });
  const rexVersion = await adapter.assertAvailable();
  const rex = rexCommand(binary, endpoint);
  const cwd = join(scratch, "child's working directory");
  await mkdir(cwd, { mode: 0o700 });
  const baseDirectory = join(scratch, "fleet");
  const parentSessionId = "rex-smoke-parent";
  const childName = "Pi Fleet Rex smoke child";
  const launchId = randomUUID();
  const kickoffCapability = randomUUID();
  const shutdownKey = randomBytes(32);
  const group = createGroup();
  const invite = formatInvite(group.secret);
  const parent = new FleetTransport({
    group,
    baseDirectory,
    peer: {
      protocolVersion: FLEET_PROTOCOL_VERSION,
      sessionId: parentSessionId,
      cwd: scratch,
      pid: process.pid,
      acceptsRequests: true,
    },
    onMessage: () => undefined,
  });
  let launcher: PiLauncher | undefined;
  let terminalId: string;
  let directory: string;
  try {
    await parent.start();
    assert(parent.endpointManifest, "Fleet parent did not publish its endpoint");
    directory = parent.endpointManifest.directory;
    launcher = await createPiLauncher(
      {
        command: process.execPath,
        args: [fileURLToPath(new URL("../test/launch-child-fixture.js", import.meta.url))],
      },
      directory,
      {
        ...launchEnvelopeEnvironment({
          invite,
          parentSessionId,
          launchId,
          kickoffCapability,
          shutdownKey,
          childName,
          acceptsRequests: true,
        }),
        PI_FLEET_TEST_BASE: baseDirectory,
      },
    );
    assert.equal((await lstat(launcher.path)).mode & 0o777, 0o700, "Fleet launcher is not private");
    const split = await adapter.spawnSplit({
      direction: "right",
      cwd,
      launcherCommand: launcher.command,
      environment: {},
      isCurrent: () => true,
    });
    terminalId = split.terminalId;
    assert.equal(split.version, rexVersion, "Rex version changed during the split");
    await assertRightSplit(rex, anchorId, terminalId);

    const child = await waitFor(
      async () => (await parent.listPeers()).find((peer) => peer.launchId === launchId),
      "Authenticated Fleet child did not become ready",
    );
    assert.equal(child.cwd, cwd, "Authenticated Fleet child was not in the requested cwd");
    assert.equal(child.name, childName, "Authenticated Fleet child did not use its launch name");
    await assert.rejects(lstat(launcher.path), { code: "ENOENT" }, "Fleet launcher did not delete itself");

    const issuedAt = Date.now();
    const kickoff: FleetMessage = {
      id: randomUUID(),
      fromSessionId: parentSessionId,
      fromCwd: scratch,
      toSessionId: child.sessionId,
      mode: "kickoff",
      text: "Pi Fleet deterministic Rex smoke kickoff.",
      issuedAt,
      expiresAt: issuedAt + DEFAULT_MESSAGE_TTL_MS,
      launchId,
    };
    const ack = await parent.send(child.sessionId, kickoff, undefined, { kickoffCapability });
    assert(ack.accepted && !ack.duplicate, "Fleet child did not accept the kickoff as new");
    await rex(["block", "send", "--block", terminalId, "stop\n"]);
    await rex(["wait", "--for=5s", terminalId], 7_000);
    const events = await capture<
      | { type: "ready"; cwd: string; launchId: string; environmentConsumed: boolean }
      | { type: "message"; message: unknown }
    >(rex, terminalId, [invite, kickoffCapability, shutdownKey.toString("base64url")]);
    const [ready, receipt] = events;
    assert(
      events.length === 2 && ready?.type === "ready" && receipt?.type === "message",
      "Expected one ready event and one message in the fixture output",
    );
    assert(
      ready.cwd === cwd && ready.launchId === launchId && ready.environmentConsumed,
      "Fixture did not consume the launch envelope in the requested cwd",
    );
    assert.deepEqual(receipt.message, kickoff, "Fixture did not receive the exact kickoff");
  } finally {
    await Promise.all([launcher?.cleanup(), parent.stop()]);
  }
  assert.deepEqual(await readdir(directory), [], "Fleet runtime directory still contains launch or endpoint files");
  return {
    rexVersion,
    anchorId,
    terminalId,
    placement: "right",
    focusUnchanged: true,
    childCwd: cwd,
    authenticatedReady: true,
    environmentConsumed: true,
    kickoffAccepted: true,
    kickoffReceipts: 1,
    launcherRemoved: true,
    fleetEndpointsRemoved: true,
  };
}

type RexCommand = (args: string[], timeoutMs?: number) => Promise<string>;

async function assertRightSplit(rex: RexCommand, anchorId: string, childId: string): Promise<void> {
  const session: {
    windows: {
      focused_block_id: string;
      layers: {
        kind: string;
        layout: { split?: { direction: string; before: { block_id: string }; after: { block_id: string } } };
      }[];
    }[];
  } = JSON.parse(await rex(["session", "inspect", "--json"]));
  assert.equal(session.windows.length, 1, "Rex created a new window rather than splitting the original one");
  const [window] = session.windows;
  assert.equal(window.focused_block_id, anchorId, "Rex moved focus away from the anchor");
  const split = window.layers.find((layer) => layer.kind === "tiled")?.layout.split;
  assert(split, "Rex window did not contain the expected tiled split");
  assert.equal(split.direction, "horizontal", "Rex did not split the window horizontally");
  assert.equal(split.before.block_id, anchorId, "Rex did not place the anchor on the left");
  assert.equal(split.after.block_id, childId, "Rex did not place the child to the right of the anchor");
}

async function assertPrivateSocket(path: string): Promise<void> {
  const socket = await lstat(path);
  assert(
    socket.isSocket() && socket.uid === process.getuid?.() && (socket.mode & 0o777) === 0o600,
    "Rex socket is not private to the current user",
  );
}

async function capture<T>(rex: RexCommand, block: string, secrets: string[] = []): Promise<T[]> {
  const output = await rex(["block", "capture", "--block", block, "--unwrap", "--trim"]);
  assert(!secrets.some((secret) => output.includes(secret)), "Fixture output exposed launch credentials");
  return output
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as T);
}

async function waitFor<T>(
  check: () => T | undefined | Promise<T | undefined>,
  message: string,
  signal?: AbortSignal,
): Promise<T> {
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline) {
    signal?.throwIfAborted();
    const result = await check();
    if (result !== undefined) return result;
    await delay(50, undefined, { signal });
  }
  throw new Error(message);
}

function rexCommand(binary: string, endpoint: string, env = process.env, signal?: AbortSignal): RexCommand {
  return async (args, timeoutMs = 5_000) => {
    const result = await execute(binary, ["--autostart=false", "--timeout=3s", "--server", endpoint, ...args], {
      env,
      signal,
      timeoutMs,
    });
    assert(
      result.code === 0 && !result.killed && !result.truncated,
      `Rex ${args[0]} failed (exit status ${result.code})`,
    );
    return result.stdout;
  };
}

function execute(
  command: string,
  args: string[],
  { env, signal, timeoutMs }: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; timeoutMs: number },
): Promise<{ stdout: string; code: number; killed: boolean; truncated: boolean }> {
  return new Promise((resolve, reject) => {
    execFile(
      command,
      args,
      { env, signal, timeout: timeoutMs, maxBuffer: 16_384, killSignal: "SIGKILL" },
      (error, stdout) => {
        const truncated = error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
        if (error && typeof error.code !== "number" && !error.killed && !error.signal && !truncated) {
          reject(error);
          return;
        }
        resolve({
          stdout,
          code: typeof error?.code === "number" ? error.code : error ? 1 : 0,
          killed: Boolean(error?.killed || error?.signal),
          truncated,
        });
      },
    );
  });
}
