import assert from "node:assert/strict";
import { afterEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import type { SettingsResult } from "../src/config.js";
import { createLangfuseRuntimeFromBackend } from "../src/runtime-core.js";
import { FakeBackend } from "./support.js";

const config = {
  publicKey: "pk-fixture-secret",
  secretKey: "sk-fixture-secret",
  baseUrl: "http://127.0.0.1:1",
  captureContent: true,
};
const path = "/config/pi-otel.json";
const valid = { ok: true, config, path, warnings: [] } satisfies SettingsResult;

afterEach(() => vi.doUnmock("../src/tracing.js"));

async function setup(settings: SettingsResult = valid) {
  vi.resetModules();
  const { createOtelExtension } = await import("../src/otel.js");
  const mock = createMockPi();
  const backend = new FakeBackend();
  const createBackend = vi.fn(async () => backend);
  const factory = createOtelExtension({
    loadConfig: async () => settings,
    createBackend,
    resolveGitMetadata: async () => undefined,
  });
  assert.equal(factory(mock.pi), undefined);
  const { ctx, notifications } = createMockContext({ mode: "rpc" });
  const start = mock.events.get("session_start")?.[0];
  const shutdown = mock.events.get("session_shutdown")?.[0];
  const first = mock.events.get("before_agent_start")?.[0];
  assert.ok(start && shutdown && first);
  return {
    backend,
    createBackend,
    notifications,
    start: () => Promise.resolve(start({}, ctx)),
    shutdown: (reason: string) => Promise.resolve(shutdown({ reason }, ctx)),
    first: () => first({ prompt: "first event", images: [] }, ctx),
  };
}

test.each([true, false])("missing or invalid settings skip the recorder (missing: %s)", async (missing) => {
  const load = vi.fn(async (original: () => Promise<unknown>) => original());
  vi.doMock("../src/tracing.js", load);
  const fixture = await setup({
    ok: false,
    path,
    warnings: [],
    reason: "invalid fixture settings",
    ...(missing && { missing: true }),
  });
  await fixture.start();
  await fixture.first();
  await fixture.shutdown("quit");
  assert.equal(load.mock.calls.length, 0);
  assert.equal(fixture.createBackend.mock.calls.length, 0);
  assert.equal(fixture.notifications.length, missing ? 0 : 1);
});

test("an import rejection warns without allocating a backend or leaking credentials", async () => {
  vi.doMock("../src/tracing.js", async () => {
    throw new Error(`recorder unavailable for ${config.secretKey}`);
  });
  const fixture = await setup();
  await fixture.start();
  await fixture.first();
  await fixture.shutdown("quit");
  assert.equal(fixture.createBackend.mock.calls.length, 0);
  assert.equal(fixture.notifications.length, 1);
  assert.match(fixture.notifications[0]?.message ?? "", /Langfuse tracing could not start/u);
  assert.doesNotMatch(fixture.notifications[0]?.message ?? "", /sk-fixture-secret/u);
});

function delayRecorderImport() {
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  vi.doMock("../src/tracing.js", async (original) => {
    entered.resolve();
    await release.promise;
    return original();
  });
  return { entered: entered.promise, release: release.resolve };
}

test.each(["quit", "reload"])("%s drains a recorder import without allocating a stale backend", async (reason) => {
  const { entered, release } = delayRecorderImport();
  const fixture = await setup();
  const startup = fixture.start();
  let shutdown: Promise<unknown> | undefined;
  try {
    await entered;
    assert.equal(fixture.createBackend.mock.calls.length, 0);
    let settled = false;
    shutdown = fixture.shutdown(reason).then(() => {
      settled = true;
    });
    await Promise.resolve();
    assert.equal(settled, false);
  } finally {
    release();
    await Promise.all([startup, shutdown]);
  }
  assert.equal(fixture.createBackend.mock.calls.length, 0);
  assert.deepEqual(fixture.notifications, []);

  if (reason === "reload") {
    await fixture.start();
    await fixture.first();
    assert.deepEqual(fixture.backend.observations[0]?.attributes.input, { prompt: "first event" });
    await fixture.shutdown("quit");
    assert.equal(fixture.backend.observations[0]?.endCalls, 1);
    assert.equal(fixture.backend.flushes, 1);
    assert.equal(fixture.backend.shutdowns, 1);
  }
});

test("an embedded host can dispose while the recorder import is pending", async () => {
  const { entered, release } = delayRecorderImport();
  vi.resetModules();
  const { createPiLangfuseSession } = await import("../src/index.js");
  const backend = new FakeBackend();
  const runtime = createLangfuseRuntimeFromBackend(backend);
  const session = createPiLangfuseSession(runtime);
  const mock = createMockPi();
  assert.equal(session.extension(mock.pi), undefined);
  const { ctx } = createMockContext({ mode: "rpc" });
  const startup = mock.events.get("session_start")?.[0]?.({}, ctx);
  let disposed: Promise<void> | undefined;
  try {
    await entered;
    let settled = false;
    disposed = session.dispose().then(() => {
      settled = true;
    });
    await Promise.resolve();
    assert.equal(settled, false);
  } finally {
    release();
    await Promise.all([startup, disposed ?? session.dispose()]);
  }
  await mock.events.get("before_agent_start")?.[0]?.({ prompt: "stale", images: [] }, ctx);
  assert.equal(backend.observations.length, 0);
  assert.equal(runtime.closed, false);
  assert.equal(backend.flushes, 0);
  await runtime.shutdown();
});
