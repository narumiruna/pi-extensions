import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, test, vi } from "vitest";
import type { ConnectionOptions, DaemonConnection } from "../src/client.js";
import type { Callback, ClientFacts, Identity } from "../src/protocol.js";

const callback: Callback = {
  id: randomUUID(),
  job: randomUUID(),
  kind: "merge-review",
  payload: {},
  review: { offer: "a".repeat(64), pages: 2, bytes: 64_000, sha256: "b".repeat(64) },
};

async function withClient(
  options: ConnectionOptions,
  offer: Callback | undefined,
  run: (fixture: {
    connection: DaemonConnection;
    answer: Promise<unknown>;
    detaching: Promise<void>;
    identity: Identity;
  }) => Promise<void>,
) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pi-sync-lazy-client-")));
  await using resources = new AsyncDisposableStack();
  resources.defer(() => fs.rm(root, { recursive: true, force: true }));
  const { runtimePaths } = await import("../src/identity.js");
  const transport = await import("../src/client-transport.js");
  const { DaemonConnection } = await import("../src/client.js");
  const facts: ClientFacts = {
    id: randomUUID(),
    generation: randomUUID(),
    pid: process.pid,
    cwd: root,
    mode: "rpc",
    hasUI: true,
    idle: true,
  };
  const identity: Identity = { root, instance: randomUUID(), token: randomUUID(), version: 1, pid: process.pid };
  const answer = Promise.withResolvers<unknown>();
  const detaching = Promise.withResolvers<void>();
  const reply = { cursor: 0, callbacks: offer ? [offer] : [], events: [], contact: "active" };
  const transportMock = vi.spyOn(transport, "requestDaemon").mockImplementation(async (...args) => {
    const [, , method, params, signal] = args;
    switch (method) {
      case "attach":
      case "update":
      case "pause":
        return reply;
      case "poll": {
        const job = (params as { job?: string }).job;
        if (job)
          return { ...reply, job: { id: job, phase: "done", result: { foregroundQueueCleanup: "before-mutation" } } };
        signal?.throwIfAborted();
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
        });
      }
      case "submit":
        return {};
      case "answer":
        answer.resolve(params);
        return {};
      case "handoff":
      case "detach":
        detaching.resolve();
        return { ...reply, callbacks: [], contact: "inactive" };
      default:
        throw new Error(`Unexpected mock RPC: ${method}`);
    }
  });
  resources.defer(() => transportMock.mockRestore());
  const connection = new DaemonConnection(await runtimePaths(root), identity, facts, options);
  resources.defer(() => connection.dispose());
  await connection.attach();
  await run({ connection, answer: answer.promise, detaching: detaching.promise, identity });
}

function importGate() {
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  return {
    started: started.promise,
    release: release.resolve,
    async wait() {
      started.resolve();
      await release.promise;
    },
  };
}

afterEach(() => {
  vi.doUnmock("../src/paged-review.js");
  vi.doUnmock("../src/daemon-recovery.js");
  vi.doUnmock("../src/daemon-status.js");
  vi.resetModules();
});

const cancelled = "Client callback cancelled or failed.";

test.each(["available", "no presenter", "rejected", "facts replaced", "paused", "disposed"] as const)(
  "exact review import: %s",
  async (state) => {
    const gate = importGate();
    let imports = 0;
    let presentations = 0;
    const presentPagedReview = vi.fn<typeof import("../src/paged-review.js").presentPagedReview>();
    presentPagedReview.mockImplementation(async (_scope, offer, signal, present) => {
      await present(offer, async () => "unused", signal);
      return false;
    });
    vi.doMock("../src/paged-review.js", async () => {
      imports++;
      await gate.wait();
      if (state === "rejected") throw new Error("Missing review implementation.");
      return { presentPagedReview, reviewScope: vi.fn() };
    });
    const mergeReview = async () => {
      presentations++;
      return false;
    };
    await withClient(
      {
        callback: async () => assert.fail("An exact offer must not go to the legacy presenter."),
        mergeReview: state === "no presenter" ? undefined : mergeReview,
      },
      callback,
      async ({ connection, answer, detaching }) => {
        const { id: client, generation } = connection.facts;
        let disposed: Promise<void> | undefined;
        try {
          if (state !== "no presenter") await gate.started;
          if (state === "facts replaced") await connection.update({ ...connection.facts, sessionId: randomUUID() });
          if (state === "paused") await connection.pause();
          if (state === "disposed") {
            disposed = connection.dispose({ kind: "replace" });
            await detaching;
          }
        } finally {
          gate.release();
          await disposed;
        }
        if (state !== "disposed") {
          assert.deepEqual(await answer, {
            client,
            generation,
            id: callback.id,
            ...(state === "available" ? { value: false } : { error: cancelled }),
          });
        }
        assert.equal(imports, state === "no presenter" ? 0 : 1);
        assert.equal(presentPagedReview.mock.calls.length, state === "available" ? 1 : 0);
        assert.equal(presentations, state === "available" ? 1 : 0);
      },
    );
  },
);

test.each(["available", "cancelled", "rejected", "facts replaced", "paused", "disposed"] as const)(
  "foreground recovery import: %s",
  async (state) => {
    const gate = importGate();
    const stop = vi.fn<typeof import("../src/daemon-recovery.js").stopDaemonAfterForegroundQueueFailure>();
    stop.mockResolvedValue(undefined);
    vi.doMock("../src/daemon-recovery.js", async () => {
      await gate.wait();
      if (state === "rejected") throw new Error("Missing recovery implementation.");
      return { stopDaemonAfterForegroundQueueFailure: stop };
    });
    await withClient({ callback: async () => false }, undefined, async ({ connection, detaching, identity }) => {
      let job = "";
      await connection.run("pull.foreground", {}, undefined, undefined, (id) => {
        job = id;
      });
      assert.equal(connection.canRecoverForeground(job), true);
      const controller = new AbortController();
      const reason = new Error("Cancelled by caller.");
      const attempt = connection.recoverForeground(job, controller.signal);
      const result = state === "available" ? attempt : assert.rejects(attempt, state === "cancelled" ? reason : Error);
      let disposed: Promise<void> | undefined;
      try {
        await gate.started;
        assert.equal(connection.canRecoverForeground(job), false);
        await assert.rejects(connection.recoverForeground(job, new AbortController().signal), /could not verify/u);
        if (state === "cancelled") controller.abort(reason);
        if (state === "facts replaced") await connection.update({ ...connection.facts, sessionId: randomUUID() });
        if (state === "paused") await connection.pause();
        if (state === "disposed") {
          disposed = connection.dispose();
          await detaching;
        }
      } finally {
        gate.release();
        await Promise.all([result, disposed]);
      }
      assert.equal(connection.canRecoverForeground(job), false);
      assert.equal(stop.mock.calls.length, state === "available" ? 1 : 0);
      if (state === "available") {
        const [, owner, target] = stop.mock.calls[0];
        assert.equal(owner, identity);
        assert.equal(target.job, job);
        assert.equal(target.client, connection.facts.id);
        assert.equal(target.generation, connection.facts.generation);
      }
    });
  },
);

test("public recovery wrappers honor pre-abort, cancellation during import and original reviewed target", async () => {
  const gate = importGate();
  const stopDaemonForRecovery = vi.fn<typeof import("../src/daemon-recovery.js").stopDaemonForRecovery>();
  const inspectDaemonRecovery = vi.fn<typeof import("../src/daemon-recovery.js").inspectDaemonRecovery>();
  stopDaemonForRecovery.mockResolvedValue(undefined);
  let imports = 0;
  vi.doMock("../src/daemon-recovery.js", async () => {
    imports++;
    await gate.wait();
    return { stopDaemonForRecovery, inspectDaemonRecovery };
  });
  const api = await import("../src/index.js");
  const root = process.env.PI_CODING_AGENT_DIR ?? assert.fail("Expected isolated Vitest agent directory.");
  const target = { root, pid: process.pid, instance: randomUUID() };
  const reviewed = { ...target };
  const reason = new Error("cancelled");
  await assert.rejects(api.stopDaemonForRecovery(target, AbortSignal.abort(reason)), reason);
  assert.equal(imports, 0);
  const stop = api.stopDaemonForRecovery(target);
  const controller = new AbortController();
  const inspection = assert.rejects(api.inspectDaemonRecovery(root, controller.signal), reason);
  try {
    await gate.started;
    controller.abort(reason);
    target.instance = randomUUID();
  } finally {
    gate.release();
    await Promise.all([stop, inspection]);
  }
  assert.equal(imports, 1);
  assert.deepEqual(stopDaemonForRecovery.mock.calls, [[reviewed, undefined]]);
  assert.equal(inspectDaemonRecovery.mock.calls.length, 0);
});

test("public status wrapper rechecks cancellation before making a request", async () => {
  const gate = importGate();
  const inspectDaemonStatus = vi.fn();
  vi.doMock("../src/daemon-status.js", async () => {
    await gate.wait();
    return { inspectDaemonStatus };
  });
  const api = await import("../src/index.js");
  const root = process.env.PI_CODING_AGENT_DIR ?? assert.fail("Expected isolated Vitest agent directory.");
  const controller = new AbortController();
  const reason = new Error("cancelled");
  const status = assert.rejects(api.inspectDaemonStatus(root, controller.signal), reason);
  try {
    await gate.started;
    controller.abort(reason);
  } finally {
    gate.release();
    await status;
  }
  assert.equal(inspectDaemonStatus.mock.calls.length, 0);
});
