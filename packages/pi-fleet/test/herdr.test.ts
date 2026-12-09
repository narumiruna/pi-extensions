import assert from "node:assert/strict";
import { test } from "vitest";
import { HerdrAdapter, type HerdrCommandExecutor, HerdrLaunchError } from "../src/herdr.js";

function result(stdout = "", stderr = "", code = 0, killed = false) {
  return { stdout, stderr, code, killed };
}

function splitJson(paneId: string) {
  return `{"id":"cli:pane:split","result":{"pane":{"pane_id":"${paneId}","terminal_id":"term_abc","workspace_id":"w7C"},"type":"pane_info"}}\n`;
}

function adapter(execute: HerdrCommandExecutor, overrides: { herdrEnvironment?: string; herdrPaneId?: string } = {}) {
  return new HerdrAdapter({
    execute,
    herdrEnvironment: overrides.herdrEnvironment === undefined ? "1" : overrides.herdrEnvironment,
    herdrPaneId: overrides.herdrPaneId === undefined ? "w77:pE" : overrides.herdrPaneId,
  });
}

test("Herdr adapter requires a current pane and Herdr 0.9.5 or newer", async () => {
  await assert.rejects(
    adapter(async () => result("herdr 0.9.5\n"), { herdrEnvironment: "" }).assertAvailable(),
    /running inside Herdr/iu,
  );
  await assert.rejects(
    adapter(async () => result("herdr 0.9.5\n"), { herdrEnvironment: "0" }).assertAvailable(),
    /running inside Herdr/iu,
  );
  await assert.rejects(
    adapter(async () => result("herdr 0.9.5\n"), { herdrPaneId: "%7" }).assertAvailable(),
    /current Herdr pane/iu,
  );
  await assert.rejects(adapter(async () => result("herdr 0.9.4\n")).assertAvailable(), /0\.9\.5/u);
  await assert.rejects(adapter(async () => result("unexpected\n")).assertAvailable(), /version/iu);
  assert.equal(await adapter(async () => result("herdr 0.9.5\n")).assertAvailable(), "0.9.5");
});

test("Herdr split passes the launch environment, keeps focus, and runs the private launcher", async () => {
  for (const direction of ["right", "down", "left", "up"] as const) {
    const calls: Array<{ command: string; args: string[] }> = [];
    const herdr = adapter(async (command, args) => {
      calls.push({ command, args });
      if (calls.length === 1) return result("herdr 0.9.5\n");
      if (calls.length === 2) return result(splitJson("w7C:p9"));
      return result();
    });
    assert.deepEqual(
      await herdr.spawnSplit({
        direction,
        cwd: "/tmp/project ' quoted",
        launcherCommand: "/tmp/launcher path",
        environment: { PI_FLEET_SESSION: "s2", PI_FLEET_INVITE: "pifleet:v1:token" },
        isCurrent: () => true,
      }),
      { terminalId: "w7C:p9", version: "0.9.5" },
    );
    assert.deepEqual(calls[0], { command: "herdr", args: ["--version"] });
    assert.deepEqual(calls[1], {
      command: "herdr",
      args: [
        "pane",
        "split",
        "--current",
        "--direction",
        direction === "down" || direction === "up" ? "down" : "right",
        "--cwd",
        "/tmp/project ' quoted",
        "--env",
        "PI_FLEET_INVITE=pifleet:v1:token",
        "--env",
        "PI_FLEET_SESSION=s2",
        "--no-focus",
      ],
    });
    if (direction === "left" || direction === "up") {
      assert.deepEqual(calls[2], {
        command: "herdr",
        args: ["pane", "swap", "--direction", direction, "--pane", "w7C:p9"],
      });
      assert.deepEqual(calls[3], {
        command: "herdr",
        args: ["pane", "run", "w7C:p9", "/tmp/launcher path"],
      });
    } else {
      assert.deepEqual(calls[2], { command: "herdr", args: ["pane", "run", "w7C:p9", "/tmp/launcher path"] });
      assert.equal(calls.length, 3);
    }
  }
});

test("Herdr adapter rejects invalid split input before running Herdr", async () => {
  let calls = 0;
  const herdr = adapter(async () => {
    calls += 1;
    return result("herdr 0.9.5\n");
  });
  await assert.rejects(
    herdr.spawnSplit({
      direction: "auto" as "right",
      cwd: "/tmp",
      launcherCommand: "/tmp/launcher",
      environment: {},
      isCurrent: () => true,
    }),
    /split direction is invalid/u,
  );
  await assert.rejects(
    herdr.spawnSplit({
      direction: "right",
      cwd: "/tmp",
      launcherCommand: "/tmp/launcher",
      environment: { "bad-key": "value" },
      isCurrent: () => true,
    }),
    /launch environment is invalid/u,
  );
  await assert.rejects(
    herdr.spawnSplit({
      direction: "right",
      cwd: "",
      launcherCommand: "/tmp/launcher",
      environment: {},
      isCurrent: () => true,
    }),
    /working directory is invalid/u,
  );
  assert.equal(calls, 0);
});

test("Herdr adapter cancels and suppresses stale work before split creation", async () => {
  let calls = 0;
  const herdr = adapter(async () => {
    calls += 1;
    return result("herdr 0.9.5\n");
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    herdr.spawnSplit({
      direction: "right",
      cwd: "/tmp",
      launcherCommand: "/tmp/launcher",
      environment: {},
      signal: controller.signal,
      isCurrent: () => true,
    }),
    /aborted/u,
  );
  assert.equal(calls, 0);

  let current = true;
  calls = 0;
  const stale = adapter(async () => {
    calls += 1;
    current = false;
    return result("herdr 0.9.5\n");
  });
  await assert.rejects(
    stale.spawnSplit({
      direction: "down",
      cwd: "/tmp",
      launcherCommand: "/tmp/launcher",
      environment: {},
      isCurrent: () => current,
    }),
    (error: unknown) => error instanceof HerdrLaunchError && !error.splitCreated && /stale/u.test(error.message),
  );
  assert.equal(calls, 1);
});

test("Herdr adapter reports split failures without claiming a pane it did not create", async () => {
  let calls = 0;
  const herdr = adapter(async () => {
    calls += 1;
    if (calls === 1) return result("herdr 0.9.5\n");
    return result("", '{"error":{"code":"no_server","message":"no running server"}}', 1);
  });
  await assert.rejects(
    herdr.spawnSplit({
      direction: "right",
      cwd: "/tmp",
      launcherCommand: "/tmp/launcher",
      environment: {},
      isCurrent: () => true,
    }),
    (error: unknown) =>
      error instanceof HerdrLaunchError && !error.splitCreated && /no running session/iu.test(error.message),
  );

  calls = 0;
  const unsupported = adapter(async () => {
    calls += 1;
    return calls === 1 ? result("herdr 0.9.5\n") : result("", "unexpected argument '--no-focus' found", 2);
  });
  await assert.rejects(
    unsupported.spawnSplit({
      direction: "right",
      cwd: "/tmp",
      launcherCommand: "/tmp/launcher",
      environment: {},
      isCurrent: () => true,
    }),
    (error: unknown) =>
      error instanceof HerdrLaunchError && !error.splitCreated && /requires Herdr 0\.9\.5/u.test(error.message),
  );
});

test("Herdr adapter reports post-split cancellation, identity, placement, run, and stale failures as partial", async () => {
  const during = new AbortController();
  let calls = 0;
  const cancelled = adapter(async () => {
    calls += 1;
    if (calls === 1) return result("herdr 0.9.5\n");
    during.abort();
    return result(splitJson("w7C:pA"));
  });
  await assert.rejects(
    cancelled.spawnSplit({
      direction: "right",
      cwd: "/tmp",
      launcherCommand: "/tmp/launcher",
      environment: {},
      signal: during.signal,
      isCurrent: () => true,
    }),
    (error: unknown) =>
      error instanceof HerdrLaunchError &&
      error.splitCreated &&
      error.terminalId === "w7C:pA" &&
      /cancelled/u.test(error.message),
  );

  calls = 0;
  const invalid = adapter(async () => {
    calls += 1;
    return calls === 1 ? result("herdr 0.9.5\n") : result("not-json\n");
  });
  await assert.rejects(
    invalid.spawnSplit({
      direction: "right",
      cwd: "/tmp",
      launcherCommand: "/tmp/launcher",
      environment: {},
      isCurrent: () => true,
    }),
    (error: unknown) =>
      error instanceof HerdrLaunchError &&
      error.splitCreated &&
      error.terminalId === undefined &&
      /no pane identity/u.test(error.message),
  );

  calls = 0;
  const placement = adapter(async () => {
    calls += 1;
    if (calls === 1) return result("herdr 0.9.5\n");
    if (calls === 2) return result(splitJson("w7C:pB"));
    return result("", "swap rejected", 1);
  });
  await assert.rejects(
    placement.spawnSplit({
      direction: "left",
      cwd: "/tmp",
      launcherCommand: "/tmp/launcher",
      environment: {},
      isCurrent: () => true,
    }),
    (error: unknown) =>
      error instanceof HerdrLaunchError &&
      error.splitCreated &&
      error.terminalId === "w7C:pB" &&
      /placement/u.test(error.message),
  );

  calls = 0;
  const run = adapter(async () => {
    calls += 1;
    if (calls === 1) return result("herdr 0.9.5\n");
    if (calls === 2) return result(splitJson("w7C:pC"));
    return result("", '{"error":{"code":"pane_not_found","message":"no such pane"}}', 1);
  });
  await assert.rejects(
    run.spawnSplit({
      direction: "right",
      cwd: "/tmp",
      launcherCommand: "/tmp/launcher",
      environment: {},
      isCurrent: () => true,
    }),
    (error: unknown) =>
      error instanceof HerdrLaunchError &&
      error.splitCreated &&
      error.terminalId === "w7C:pC" &&
      /launcher submission/u.test(error.message),
  );

  let current = true;
  calls = 0;
  const stale = adapter(async () => {
    calls += 1;
    if (calls === 1) return result("herdr 0.9.5\n");
    if (calls === 2) return result(splitJson("w7C:pD"));
    current = false;
    return result();
  });
  await assert.rejects(
    stale.spawnSplit({
      direction: "left",
      cwd: "/tmp",
      launcherCommand: "/tmp/launcher",
      environment: {},
      isCurrent: () => current,
    }),
    (error: unknown) =>
      error instanceof HerdrLaunchError &&
      error.splitCreated &&
      error.terminalId === "w7C:pD" &&
      /stale/u.test(error.message),
  );
});
