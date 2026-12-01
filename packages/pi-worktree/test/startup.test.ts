import assert from "node:assert/strict";
import { mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { createWorktreeSettingsRuntime } from "../src/settings.js";
import worktreeExtension from "../src/worktree.js";
import { type ExecFunction, porcelain, result } from "./command-test-support.js";

type ExtensionOptions = NonNullable<Parameters<typeof worktreeExtension>[1]>;
type CommandModule = Awaited<ReturnType<NonNullable<ExtensionOptions["loadCommand"]>>>;

function register(options: ExtensionOptions, exec: ExecFunction) {
  const mock = createMockPi();
  Object.assign(mock.rawPi, { exec });
  worktreeExtension(mock.pi, options);
  const command = mock.commands.get("worktree");
  const start = mock.events.get("session_start")?.[0];
  const shutdown = mock.events.get("session_shutdown")?.[0];
  assert.ok(command && start && shutdown);
  return { run: command.handler, start, shutdown };
}

const noExec: ExecFunction = async () => assert.fail("unexpected Git call");
const noLoad = async () => assert.fail("unexpected command import");

test("registration, settings hooks, invalid arguments, and unsupported modes do not load the command", async () => {
  let loads = 0;
  let waits = 0;
  let gitCalls = 0;
  const { run, start, shutdown } = register(
    {
      loadCommand: async () => {
        loads += 1;
        return noLoad();
      },
    },
    async () => {
      gitCalls += 1;
      return noExec("git", []);
    },
  );
  for (const mode of ["tui", "rpc", "print", "json"] as const) {
    const context = createMockContext({
      mode,
      waitForIdle: async () => {
        waits += 1;
      },
    });
    await start({}, context.ctx);
    await run("add feature", context.ctx);
    assert.deepEqual(context.notifications.at(-1), {
      message: "/worktree does not accept arguments; run it without arguments to open the menu.",
      level: "warning",
    });
    if (mode === "print" || mode === "json") {
      await run("", context.ctx);
      assert.deepEqual(context.notifications.at(-1), {
        message: "/worktree requires TUI or RPC mode.",
        level: "error",
      });
    }
    await shutdown({}, context.ctx);
  }
  assert.deepEqual({ loads, waits, gitCalls }, { loads: 0, waits: 0, gitCalls: 0 });
});

test("overlapping first invocations keep their contexts and wait for the implementation before opening either menu", async () => {
  const ready = Promise.withResolvers<CommandModule>();
  const calls: string[] = [];
  let loads = 0;
  const { run } = register(
    {
      loadCommand: () => {
        loads += 1;
        return ready.promise;
      },
    },
    async (_command, args, options) => {
      const cwd = options?.cwd ?? assert.fail("missing cwd");
      calls.push(`${cwd}:${args[0]}`);
      return args[0] === "worktree" ? result(porcelain([{ path: cwd, branch: "main" }])) : result(`${cwd}\n`);
    },
  );
  function invoke(cwd: string, mode: "tui" | "rpc") {
    const menus: string[] = [];
    const context = createMockContext({
      cwd,
      mode,
      waitForIdle: async () => calls.push(`${cwd}:idle`),
      select: async (title: string) => {
        menus.push(title);
        return undefined;
      },
    });
    return { pending: run("", context.ctx), menus, notifications: context.notifications };
  }
  const first = invoke("/first", "tui");
  const second = invoke("/second", "rpc");
  assert.equal(loads, 2);
  assert.equal(calls.length, 0);
  ready.resolve(await import("../src/command.js"));
  await Promise.all([first.pending, second.pending]);
  for (const [invocation, cwd] of [
    [first, "/first"],
    [second, "/second"],
  ] as const) {
    assert.deepEqual(
      calls.filter((call) => call.startsWith(cwd)),
      [`${cwd}:idle`, `${cwd}:worktree`, `${cwd}:rev-parse`],
    );
    assert.equal(invocation.menus.length, 1);
    assert.ok(invocation.menus[0]?.includes(`Current: ${cwd}`));
    assert.deepEqual(invocation.notifications, []);
  }
});

for (const reason of ["replacement", "shutdown", "abort"] as const) {
  test(`a delayed import cannot use the old command context after ${reason}`, async () => {
    const ready = Promise.withResolvers<CommandModule>();
    const rejected = Promise.withResolvers<CommandModule>();
    let loads = 0;
    let executions = 0;
    const { run, start, shutdown } = register(
      { loadCommand: () => (++loads === 1 ? ready.promise : rejected.promise) },
      noExec,
    );
    const controller = new AbortController();
    const context = createMockContext({ mode: "rpc", signal: controller.signal });
    const resolvedCommand = run("", context.ctx);
    const rejectedCommand = run("", context.ctx);
    assert.equal(loads, 2);
    if (reason === "replacement") await start({}, createMockContext({ mode: "rpc" }).ctx);
    else if (reason === "shutdown") await shutdown({}, context.ctx);
    else controller.abort();
    ready.resolve({
      runWorktreeCommand: async () => {
        executions += 1;
      },
    });
    rejected.reject(new Error("stale load failure"));
    await Promise.all([resolvedCommand, rejectedCommand]);
    assert.equal(executions, 0);
    assert.deepEqual(context.notifications, []);
    if (reason === "shutdown") {
      await run("", context.ctx);
      assert.equal(loads, 2);
    }
  });
}

test("a current import failure is reported, and a later command can use a successful load", async () => {
  let loads = 0;
  let executions = 0;
  const { run } = register(
    {
      loadCommand: async () => {
        if (++loads === 1) throw new Error("could not load implementation");
        return {
          runWorktreeCommand: async () => {
            executions += 1;
          },
        };
      },
    },
    noExec,
  );
  const context = createMockContext({ mode: "rpc" });
  await run("", context.ctx);
  assert.deepEqual(context.notifications, [{ message: "could not load implementation", level: "error" }]);
  await run("", context.ctx);
  assert.equal(executions, 1);
  assert.equal(context.notifications.length, 1);
});

test("a Git capability failure is reported in the command mode without opening a menu", async () => {
  const { run } = register({}, async () => {
    throw new Error("spawn git ENOENT");
  });
  for (const mode of ["tui", "rpc"]) {
    let menus = 0;
    const openMenu = async () => {
      menus += 1;
    };
    const context = createMockContext({ mode, select: openMenu, custom: openMenu });
    await run("", context.ctx);
    assert.equal(menus, 0);
    assert.deepEqual(context.notifications, [
      { message: "Git executable was not found. Install Git and retry.", level: "error" },
    ]);
  }
});

test("shutdown waits for queued settings publication and replacement reload sees the saved value without a menu", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-worktree-shutdown-"));
  const path = join(root, "pi-worktree.json");
  const started = Promise.withResolvers<void>();
  const publish = Promise.withResolvers<void>();
  const settings = createWorktreeSettingsRuntime({
    path,
    home: "/home/alice",
    platform: "linux",
    operations: {
      async rename(source, destination) {
        started.resolve();
        await publish.promise;
        await rename(source, destination);
      },
    },
  });
  const context = createMockContext({ mode: "rpc" });
  const { start, shutdown } = register({ settings, loadCommand: noLoad }, noExec);
  try {
    await writeFile(path, '{"worktreeRoot":"/previous","unknown":42}\n');
    await start({}, context.ctx);
    assert.equal(settings.get().effectiveRoot, "/previous");
    const saving = settings.save("/updated");
    await started.promise;
    let flushed = false;
    const shutdownTask = Promise.resolve(shutdown({}, context.ctx)).then(() => {
      flushed = true;
    });
    await Promise.resolve();
    assert.equal(flushed, false);
    const replacement = createMockContext({ mode: "rpc" });
    const starting = start({}, replacement.ctx);
    publish.resolve();
    await Promise.all([saving, shutdownTask, starting]);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")), { worktreeRoot: "/updated", unknown: 42 });
    assert.equal(settings.get().effectiveRoot, "/updated");
    assert.deepEqual(replacement.notifications, []);
  } finally {
    publish.resolve();
    await settings.flush?.();
    await rm(root, { recursive: true, force: true });
  }
});
