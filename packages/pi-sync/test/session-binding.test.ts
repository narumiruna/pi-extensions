import assert from "node:assert/strict";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { withTempHome } from "./helpers.js";
import { deferred } from "./startup-check-helpers.js";

async function fixture() {
  vi.resetModules();
  const { PiDaemonClient, piDaemonClient, withPiDaemonClient } = await import("../src/daemon/pi-client.js");
  const { default: sync } = await import("../src/sync-extension.js");
  const mock = createMockPi();
  const first = createMockContext({ mode: "rpc" });
  sync(mock.pi);
  const start = mock.events.get("session_start")?.[0];
  const settled = mock.events.get("agent_settled")?.[0];
  const shutdown = mock.events.get("session_shutdown")?.[0];
  assert.ok(start && settled && shutdown);
  await start({ reason: "startup" }, first.ctx);
  return { PiDaemonClient, piDaemonClient, withPiDaemonClient, first, start, settled, shutdown };
}

for (const manager of ["same", "different"] as const) {
  test(`settling across a ${manager}-manager replacement never adopts the new client`, () =>
    withTempHome(async () => {
      const f = await fixture();
      const next =
        manager === "same" ? f.first : createMockContext({ mode: "rpc", ui: (f.first.ctx as ExtensionContext).ui });
      const old = f.piDaemonClient(f.first.ctx);
      const entered = deferred();
      const release = deferred();
      const publications: InstanceType<typeof f.PiDaemonClient>[] = [];
      const failure = new Error("Current facts update failed.");
      const busy = vi.spyOn(f.PiDaemonClient.prototype, "setBusy").mockImplementation(async function (
        this: InstanceType<typeof f.PiDaemonClient>,
        reason,
        busy,
      ) {
        assert.equal(reason, "agent");
        assert.equal(busy, false);
        if (this === old) {
          entered.resolve();
          await release.promise;
        }
        this.validate();
        publications.push(this);
        throw failure;
      });
      const pending = Promise.resolve().then(() => f.settled({}, f.first.ctx));
      const oldCommand = f.withPiDaemonClient(f.first.ctx, async (ctx) => {
        await release.promise;
        return f.piDaemonClient(ctx);
      });
      const rejected = assert.rejects(oldCommand, { name: "AbortError" });
      let active = f.first;
      try {
        await Promise.race([entered.promise, pending.then(() => assert.fail("Settling did not reach setBusy."))]);
        active = next;
        await f.start({ reason: "resume" }, next.ctx);
        const replacement = f.piDaemonClient(next.ctx);
        assert.notEqual(replacement, old);
        release.resolve();
        await pending;
        await rejected;
        if (manager === "different") await f.settled({}, f.first.ctx);
        assert.deepEqual(publications, []);
        await assert.rejects(
          async () => f.settled({}, next.ctx),
          (error) => error === failure,
        );
        assert.deepEqual(publications, [replacement]);
        assert.deepEqual(f.first.notifications, []);
      } finally {
        release.resolve();
        busy.mockRestore();
        await Promise.allSettled([pending, rejected]);
        await f.shutdown({ reason: "reload" }, active.ctx);
      }
    }));
}

for (const failureAt of ["binding", "status startup"] as const) {
  test(`failed ${failureAt} retires captured clients without clearing a newer binding`, () =>
    withTempHome(async () => {
      const f = await fixture();
      const ctx = f.first.ctx;
      const previous = f.piDaemonClient(ctx);
      const failed = createMockContext({ mode: "rpc" });
      const failure = new Error(`Failed ${failureAt}.`);
      const entered = deferred();
      const release = deferred();
      type Client = InstanceType<typeof f.PiDaemonClient>;
      const disposals: Client[] = [];
      const dispose = f.PiDaemonClient.prototype.disposeForShutdown;
      const cleanup = vi.spyOn(f.PiDaemonClient.prototype, "disposeForShutdown").mockImplementation(async function (
        this: Client,
        reason,
        target,
      ) {
        disposals.push(this);
        if (this === previous) {
          entered.resolve();
          await release.promise;
        }
        await dispose.call(this, reason, target);
      });
      let partial: Client | undefined;
      const bind = f.PiDaemonClient.bind;
      const binding = vi.spyOn(f.PiDaemonClient, "bind").mockImplementationOnce((...args) => {
        if (failureAt === "binding") throw failure;
        partial = bind(...args);
        return partial;
      });
      if (failureAt === "status startup") {
        Object.defineProperty(failed.ctx, "hasUI", {
          get: () => {
            throw failure;
          },
        });
      }
      const rejected = assert.rejects(
        async () => f.start({ reason: "resume" }, failed.ctx),
        (error) => error === failure,
      );
      let retry: Promise<unknown> | undefined;
      try {
        await Promise.race([
          entered.promise,
          rejected.then(() => assert.fail("Failed startup did not retire the previous client.")),
        ]);
        assert.equal(previous.signal.aborted, true);
        retry = Promise.resolve(f.start({ reason: "resume" }, ctx));
        const current = f.piDaemonClient(ctx);
        assert.notEqual(current, previous);
        release.resolve();
        await Promise.all([rejected, retry]);
        assert.equal(f.piDaemonClient(ctx), current);
        assert.equal(previous.ownsBinding(), false);
        assert.deepEqual(
          disposals.filter((client) => client === previous),
          [previous],
        );
        if (failureAt === "status startup") {
          assert.ok(partial);
          assert.equal(partial.ownsBinding(), false);
          assert.deepEqual(
            disposals.filter((client) => client === partial),
            [partial],
          );
        }
      } finally {
        release.resolve();
        await Promise.allSettled([rejected, retry]);
        binding.mockRestore();
        cleanup.mockRestore();
        await partial?.dispose();
        await f.shutdown({ reason: "reload" }, ctx);
      }
    }));
}

test("overlapping shutdowns share cleanup without installing a shutdown-only client as the binding", () =>
  withTempHome(async () => {
    const f = await fixture();
    const { ctx } = f.first;
    const client = f.piDaemonClient(ctx);
    const entered = deferred();
    const release = deferred();
    const disposals: InstanceType<typeof f.PiDaemonClient>[] = [];
    const dispose = f.PiDaemonClient.prototype.disposeForShutdown;
    const cleanup = vi.spyOn(f.PiDaemonClient.prototype, "disposeForShutdown").mockImplementation(function (
      this: InstanceType<typeof f.PiDaemonClient>,
      reason,
      target,
    ) {
      disposals.push(this);
      return dispose.call(this, reason, target);
    });
    let worker: InstanceType<typeof f.PiDaemonClient> | undefined;
    const attach = vi.spyOn(f.PiDaemonClient.prototype, "attachExisting").mockImplementation(async function (
      this: InstanceType<typeof f.PiDaemonClient>,
      options,
    ) {
      if (options?.allowUpgrade) return false;
      worker = this;
      entered.resolve();
      await release.promise;
      this.validate();
      return false;
    });
    const ending = Promise.resolve().then(() => f.shutdown({ reason: "quit" }, ctx));
    let repeated: Promise<unknown> | undefined;
    let replacement: Promise<unknown> | undefined;
    try {
      await Promise.race([entered.promise, ending.then(() => assert.fail("Shutdown did not reach attachExisting."))]);
      assert.ok(worker && worker !== client);
      assert.throws(() => f.piDaemonClient(ctx), { name: "AbortError" });
      repeated = Promise.resolve(f.shutdown({ reason: "quit" }, ctx));
      replacement = Promise.resolve(f.start({ reason: "reload" }, ctx));
      const current = f.piDaemonClient(ctx);
      assert.ok(current !== client && current !== worker);
      release.resolve();
      await Promise.all([ending, repeated, replacement]);
      assert.equal(f.piDaemonClient(ctx), current);
      assert.deepEqual(disposals, [client, worker]);
      assert.deepEqual(f.first.notifications, []);
    } finally {
      release.resolve();
      await Promise.allSettled([ending, repeated, replacement]);
      attach.mockRestore();
      cleanup.mockRestore();
      await f.shutdown({ reason: "reload" }, ctx);
    }
  }));
