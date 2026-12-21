import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { launchEnvelopeEnvironment } from "../src/children/envelope.js";
import { createPiLauncher, type PiLauncher } from "../src/children/launcher.js";
import {
  createGroup,
  DEFAULT_MESSAGE_TTL_MS,
  FLEET_PROTOCOL_VERSION,
  formatInvite,
} from "../src/peers/protocol/index.js";
import { FleetTransport } from "../src/peers/transport.js";
import { zmxAttachCommand } from "../src/terminals/registry.js";
import { ZmxAdapter } from "../src/terminals/zmx.js";

const exec = promisify(execFile);

try {
  console.log(JSON.stringify(await smoke(process.argv.slice(2))));
} catch (error) {
  console.error(`zmx smoke failed: ${error instanceof Error ? error.message : "unknown error"}`);
  process.exitCode = 1;
}

async function smoke(args: string[]) {
  assert.equal(process.platform, "linux", "The zmx smoke requires Linux");
  assert(args.length === 1 && isAbsolute(args[0]), "Usage: npm run smoke:pi-fleet:zmx -- /absolute/path/to/zmx");
  const binary = await realpath(args[0]);
  const cli = await realpath("../../node_modules/.bin/pi");
  const extension = await realpath("dist/index.ts");
  const controller = new AbortController();
  const { signal } = controller;
  const abort = () => controller.abort();
  process.on("SIGINT", abort);
  process.on("SIGTERM", abort);
  const scratch = await mkdtemp("/tmp/fleet-zmx-");
  const directories = {
    HOME: join(scratch, "home"),
    XDG_RUNTIME_DIR: join(scratch, "run"),
    TMPDIR: join(scratch, "tmp"),
    PI_CODING_AGENT_DIR: join(scratch, "profile"),
    ZMX_DIR: join(scratch, "zmx"),
  };
  const bin = join(scratch, "bin");
  const cwd = join(scratch, "child's working directory");
  // No inherited credentials, Pi settings, shell startup variables, or zmx targets.
  const env = {
    ...directories,
    PATH: `${bin}:/usr/bin:/bin`,
    SHELL: "/bin/bash",
    LANG: "C.UTF-8",
    TERM: "xterm-256color",
    PI_OFFLINE: "1",
  };
  const prefix = `smoke-${randomBytes(6).toString("hex")}-`;
  const environment = { ...env, ZMX_SESSION_PREFIX: prefix };
  const zmx = async (...argv: string[]) => (await exec("zmx", argv, { cwd, env, timeout: 5_000 })).stdout;
  const list = async () => (await zmx("list", "--short")).trim();
  let mayHaveLaunched = false;
  try {
    await Promise.all([...Object.values(directories), bin, cwd].map((path) => mkdir(path, { mode: 0o700 })));
    await symlink(binary, join(bin, "zmx"));
    await writeFile(
      join(env.PI_CODING_AGENT_DIR, "settings.json"),
      JSON.stringify({ defaultProjectTrust: "never", extensions: [extension] }),
    );
    const adapter = new ZmxAdapter({
      environment,
      async execute(command, argv, options) {
        const { stdout } = await exec(command, argv, {
          cwd: options.cwd ?? cwd,
          env: environment,
          timeout: options.timeoutMs,
          signal: options.signal,
        });
        return { stdout, code: 0, killed: false };
      },
    });
    const zmxVersion = await adapter.assertAvailable(signal);
    const socketDir = /^socket_dir[ \t]+(.+)$/mu.exec(await zmx("version"))?.[1];
    assert.equal(socketDir, env.ZMX_DIR, "zmx did not select the private socket directory");
    assert.equal(await list(), "", "The private zmx directory was not empty");

    const group = createGroup();
    const parentSessionId = "zmx-smoke-parent";
    const childName = "Pi Fleet zmx smoke child";
    const launchId = randomUUID();
    const invite = formatInvite(group.secret);
    const kickoffCapability = randomUUID();
    const shutdownKey = randomBytes(32);
    const parent = new FleetTransport({
      group,
      baseDirectory: join(env.XDG_RUNTIME_DIR, "pi-fleet"),
      peer: {
        protocolVersion: FLEET_PROTOCOL_VERSION,
        sessionId: parentSessionId,
        cwd: scratch,
        pid: process.pid,
        acceptsRequests: false,
      },
      onMessage: () => undefined,
    });
    let launcher: PiLauncher | undefined;
    try {
      await parent.start(signal);
      assert(parent.endpointManifest);
      launcher = await createPiLauncher(
        { command: process.execPath, args: [cli, "--agent-dir", env.PI_CODING_AGENT_DIR, "--no-session"] },
        parent.endpointManifest.directory,
        launchEnvelopeEnvironment({
          invite,
          parentSessionId,
          launchId,
          kickoffCapability,
          shutdownKey,
          childName,
          acceptsRequests: false,
        }),
        cwd,
      );
      signal.throwIfAborted();
      mayHaveLaunched = true;
      // Even on interrupt, let Pi finish starting so it can shut down before we remove its profile.
      const { terminalId, version } = await adapter.spawnDetached({
        cwd,
        launcherCommand: launcher.command,
        environment: {},
        isCurrent: () => true,
      });
      assert.equal(version, zmxVersion);
      assert(terminalId.startsWith(prefix));
      const peer = async () => (await parent.listPeers()).find((item) => item.launchId === launchId);
      const child = await waitFor(peer, "Authenticated Pi child did not join");
      try {
        signal.throwIfAborted();
        assert.equal(child.cwd, cwd);
        assert.equal(child.name, childName);
        await assert.rejects(lstat(launcher.path), { code: "ENOENT" }, "The launcher did not delete itself");

        const detached = async () => {
          assert.equal(await list(), terminalId, "Expected only the launched session");
          assert.match(await zmx("list"), /\bclients=0\b/u, "A zmx client is still attached");
          assert.deepEqual(await peer(), child, "The authenticated Pi child changed");
        };
        const screen = (text: string) =>
          waitFor(
            async () => (await zmx("history", "--screen", terminalId)).includes(text),
            "Missing Pi TUI text",
            signal,
          );
        await detached();
        await screen(childName);
        const attach = async (visible: string, input: string, expected: string) => {
          // attach can create a missing session. Check the exact target before each PTY.
          assert.equal(await list(), terminalId);
          await attachPty({ cwd, env: environment, terminalId, signal }, visible, input, () => screen(expected));
          await detached();
        };
        await attach(childName, "first-", "first-");
        const notice = "detached-notification";
        const issuedAt = Date.now();
        const ack = await parent.send(
          child.sessionId,
          {
            id: randomUUID(),
            fromSessionId: parentSessionId,
            fromCwd: scratch,
            toSessionId: child.sessionId,
            mode: "notify",
            text: notice,
            issuedAt,
            expiresAt: issuedAt + DEFAULT_MESSAGE_TTL_MS,
          },
          signal,
        );
        assert(ack.accepted && !ack.duplicate, "Pi did not accept the detached notification");
        await screen(notice);
        await attach(notice, "second", "first-second");
      } finally {
        await parent.requestShutdown(child.sessionId, { launchId, shutdownKey });
        assert.match(await zmx("wait", terminalId), /\bexit_code=0\b/u, "Pi did not exit cleanly");
        assert.deepEqual(await parent.listPeers(), [], "Pi did not leave the Fleet group");
      }
      signal.throwIfAborted();
      const history = (await zmx("history", "--scrollback", "80", terminalId)).replaceAll(/\r?\n/gu, "");
      assert(history.includes("first-second"), "zmx history did not contain the tested editor input");
      const secrets = [invite, kickoffCapability, shutdownKey.toString("base64url")];
      assert(!secrets.some((secret) => history.includes(secret)), "zmx history exposed launch credentials");
      return {
        platform: process.platform,
        zmxVersion,
        terminalId,
        sessionId: child.sessionId,
        pid: child.pid,
        sameAuthenticatedPi: true,
        interactiveAttaches: 2,
        inputPreserved: true,
        detachedNotification: true,
        cleanShutdown: true,
        historyChecked: true,
        sessionsRemaining: 0,
      };
    } finally {
      await Promise.all([launcher?.cleanup(), parent.stop()]);
    }
  } finally {
    process.off("SIGINT", abort);
    process.off("SIGTERM", abort);
    if (mayHaveLaunched) {
      // A failed submission may still have created a shell. Never kill unrelated names.
      for (const name of (await list()).split("\n")) {
        if (name.startsWith(prefix)) await zmx("kill", name, "--force");
      }
      await waitFor(async () => !(await list()), `Sessions remain in ${env.ZMX_DIR}`);
    }
    await rm(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}

async function attachPty(
  { cwd, env, terminalId, signal }: { cwd: string; env: NodeJS.ProcessEnv; terminalId: string; signal: AbortSignal },
  visible: string,
  input: string,
  verifyInput: () => Promise<unknown>,
) {
  const command = `stty rows 40 cols 120 && exec ${zmxAttachCommand(terminalId)}`;
  const client = spawn("script", ["-qefc", command, "/dev/null"], { cwd, env, timeout: 15_000 });
  const closed = new Promise<number | null>((resolve) => client.once("close", resolve));
  let output = "";
  let failure: Error | undefined;
  const fail = (error: Error) => {
    failure = error;
  };
  client.on("error", fail);
  client.stdin.on("error", fail);
  client.stderr.resume();
  client.stdout.setEncoding("utf8").on("data", (chunk) => {
    output = (output + chunk).slice(-65_536);
  });
  try {
    await waitFor(
      () => {
        if (failure) throw failure;
        assert(client.exitCode === null && client.signalCode === null, "PTY exited before attach");
        return output.includes(visible);
      },
      "PTY did not restore the Pi screen",
      signal,
    );
    client.stdin.write(input); // Never submit an editor line.
    await verifyInput();
    client.stdin.write("\x1c"); // Ctrl+\ detaches only this client.
    assert.equal(await closed, 0, "PTY did not detach cleanly");
  } finally {
    if (client.exitCode === null && client.signalCode === null) client.kill();
    await closed;
  }
}

async function waitFor<T>(check: () => T | undefined | Promise<T | undefined>, message: string, signal?: AbortSignal) {
  const deadline = performance.now() + 10_000;
  while (performance.now() < deadline) {
    signal?.throwIfAborted();
    const result = await check();
    if (result) return result;
    await delay(50, undefined, { signal });
  }
  throw new Error(message);
}
