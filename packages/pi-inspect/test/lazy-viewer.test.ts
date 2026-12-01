import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";

const loadGate = vi.hoisted(() => ({
  entered: Promise.withResolvers<void>(),
  release: Promise.withResolvers<void>(),
  enteredCount: 0,
}));
vi.mock("../src/viewer-runtime.js", async (original) => {
  loadGate.enteredCount += 1;
  loadGate.entered.resolve();
  await loadGate.release.promise;
  return original();
});

test("declined consent skips the viewer import and shutdown drains an accepted import without starting the server", async (testContext) => {
  const agentDir = await mkdtemp(join(tmpdir(), "inspector-lazy-viewer-"));
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  testContext.onTestFinished(async () => {
    vi.unstubAllEnvs();
    await rm(agentDir, { recursive: true, force: true });
  });
  const { registerInspector } = await import("../src/extension.js");
  const mock = createMockPi();
  const start = vi.fn(async () => {
    throw new Error("Viewer must not start for a stale session");
  });
  const launch = vi.fn(async () => true);
  registerInspector(mock.pi, { start, launch });
  const confirm = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const { ctx } = createMockContext({ mode: "tui", confirm });
  const handler = mock.commands.get("inspect")?.handler;
  assert.ok(handler);
  assert.equal(loadGate.enteredCount, 0);
  await handler("", ctx);
  assert.equal(loadGate.enteredCount, 0);
  const opening = handler("", ctx);
  try {
    await loadGate.entered.promise;
    const closing = Promise.all((mock.events.get("session_shutdown") ?? []).map((fn) => fn({}, ctx)));
    loadGate.release.resolve();
    await Promise.all([opening, closing]);
    assert.equal(start.mock.calls.length, 0);
    assert.equal(launch.mock.calls.length, 0);
  } finally {
    loadGate.release.resolve();
    await opening;
  }
});
