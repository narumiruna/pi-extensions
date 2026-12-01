import assert from "node:assert/strict";
import type { ExtensionToolContext, ToolDefinition } from "@earendil-works/pi-coding-agent";
import { afterEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import type { RegisteredSubagentTools } from "../src/tools.js";

const sessions: RegisteredSubagentTools[] = [];

afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.shutdown()));
  vi.doUnmock("../src/spawn-implementation.js");
  vi.unstubAllEnvs();
});

test.each(["replacement", "shutdown", "caller cancellation"] as const)(
  "a pending first spawn import cannot validate or launch after %s",
  async (exit) => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const validate = vi.fn();
    const load = vi.fn(async () => {
      entered.resolve();
      await release.promise;
      return { resolveResourceAttachments: validate };
    });
    vi.doMock("../src/spawn-implementation.js", load);
    const f = await setup();
    assert.equal(load.mock.calls.length, 0, "session startup must not evaluate the spawn implementation");
    const caller = new AbortController();
    const admission = f.spawn(caller.signal);
    const rejected =
      exit === "caller cancellation"
        ? assert.rejects(admission, { name: "AbortError" })
        : assert.rejects(admission, /session changed during attachment validation/u);
    let transition: Promise<void> | undefined;
    try {
      await entered.promise;
      if (exit === "caller cancellation") caller.abort();
      else {
        const stopped = Promise.withResolvers<void>();
        const stop = f.session.runtime.shutdown.bind(f.session.runtime);
        vi.spyOn(f.session.runtime, "shutdown").mockImplementationOnce(async () => {
          await stop();
          stopped.resolve();
        });
        transition = exit === "replacement" ? f.session.startSession() : f.session.shutdown();
        await stopped.promise;
        await Promise.resolve();
        assert.equal(f.closeBroker.mock.calls.length, 0, "cleanup must drain the import before closing the broker");
      }
      Object.defineProperty(f.context, "cwd", {
        get: () => {
          throw new Error("The old continuation read a stale context");
        },
      });
    } finally {
      release.resolve();
      await Promise.all([rejected, transition]);
    }
    assert.equal(validate.mock.calls.length, 0);
    assert.equal(f.runChild.mock.calls.length, 0);
    assert.deepEqual(f.session.runtime.inspectJobs().jobs, []);
  },
);

test("a rejected spawn import leaves the session empty and does not launch a child", async () => {
  const error = new Error("fixture spawn import failed");
  vi.doMock("../src/spawn-implementation.js", async () => {
    throw error;
  });
  const f = await setup();
  await assert.rejects(f.spawn(), (reason) => reason === error || (reason as Error).cause === error);
  assert.deepEqual(f.session.runtime.inspectJobs().jobs, []);
  assert.equal(f.runChild.mock.calls.length, 0);
});

test("overlapping first spawns validate and admit independently after one module load", async () => {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const load = vi.fn(async (importOriginal: () => Promise<unknown>) => {
    entered.resolve();
    await release.promise;
    return importOriginal();
  });
  vi.doMock("../src/spawn-implementation.js", load);
  const f = await setup();
  const first = f.spawn();
  const second = f.spawn();
  try {
    await entered.promise;
    assert.deepEqual(f.session.runtime.inspectJobs().jobs, []);
  } finally {
    release.resolve();
    await Promise.allSettled([first, second]);
  }
  const results = await Promise.all([first, second]);
  const jobIds = results.map((result) => (result.details as { jobId: string }).jobId);
  assert.equal(new Set(jobIds).size, 2);
  const terminal = await Promise.all(jobIds.map((jobId) => f.session.runtime.wait(jobId, undefined)));
  assert.deepEqual(
    terminal.map((job) => job.state),
    ["completed", "completed"],
  );
  assert.equal(load.mock.calls.length, 1);
  assert.equal(f.runChild.mock.calls.length, 2);
});

async function setup() {
  vi.stubEnv("PI_SUBAGENT_DEPTH", "0");
  vi.resetModules();
  const { registerSubagentTools } = await import("../src/tools.js");
  const { MessageBroker } = await import("../src/message-broker.js");
  const mock = createMockPi();
  const runChild = vi.fn(async () => ({ state: "completed" as const, limitations: [], truncated: false }));
  let broker!: InstanceType<typeof MessageBroker>;
  const session = registerSubagentTools(mock.pi, {
    runChild,
    createBroker: (onMessage) => (broker = new MessageBroker({ onMessage })),
  });
  sessions.push(session);
  await session.startSession();
  const { ctx } = createMockContext({
    model: { provider: "fixture", id: "model" },
    thinkingLevel: "off",
    modelRegistry: { getRegisteredProviderIds: () => [], getProviderAuthStatus: () => ({ source: "none" }) },
  });
  const execute = (mock.tools as unknown as ToolDefinition[]).find((tool) => tool.name === "subagent_spawn")?.execute;
  assert.ok(execute);
  return {
    session,
    context: ctx,
    runChild,
    closeBroker: vi.spyOn(broker, "shutdown"),
    spawn: (signal?: AbortSignal) =>
      execute("spawn", { task: "fixture" }, signal, undefined, ctx as ExtensionToolContext),
  };
}
