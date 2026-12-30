import assert from "node:assert/strict";
import { Check } from "typebox/value";
import { test, vi } from "vitest";
import { createHarness, customEntry } from "./test-harness.js";
import * as sandbox from "./tui/sandbox.js";

test("registers one sequential codemode tool for all TUI and runtime actions", () => {
  const harness = createHarness();
  assert.deepEqual(
    harness.tools.map((tool) => tool.name),
    ["pi_debug"],
  );
  const tool = harness.tool;
  assert.equal(tool.exposure, "codemode");
  assert.equal(tool.executionMode, "sequential");
  const expected = [
    "start",
    "screen",
    "send",
    "resize",
    "reply",
    "log",
    "inspect",
    "baseline",
    "diff",
    "styles",
    "replay",
    "stop",
    "status",
    "enable",
    "disable",
    "latest",
    "show",
    "compare",
    "checkpoint",
    "clear",
    "configure",
    "bundle",
  ];
  const { properties } = JSON.parse(JSON.stringify(tool.parameters));
  assert.deepEqual(properties.action.enum.toSorted(), expected.toSorted());
  assert.equal(properties.mode, undefined);
});

test("defaults to status and keeps each result format without a wrapper", async () => {
  const harness = createHarness();
  for (const args of [{}, { sections: ["cache"] }]) {
    const result = await harness.execute(args);
    assert.ok(Check(harness.tool.outputSchema, result.structuredContent));
    assert.partialDeepStrictEqual(result.structuredContent, { format: "runtime-diagnostics/v2", action: "status" });
  }
  const stopped = await harness.execute({ action: "stop" });
  assert.deepEqual(stopped.structuredContent, { kind: "stopped" });
  assert.ok(Check(harness.tool.outputSchema, stopped.structuredContent));
});

test("rejects invalid or mixed inputs before starting a terminal or changing capture", async () => {
  const harness = createHarness();
  for (const args of [
    { action: "unknown" },
    { text: "private" },
    { action: "start", sections: ["tools"] },
    { action: "disable", cols: 30 },
    { action: "clear", keys: [] },
  ]) {
    await assert.rejects(harness.execute(args), /Invalid pi_debug/);
  }
  assert.deepEqual(harness.entries, []);
  await assert.rejects(harness.execute({ action: "screen" }), /start first/);
});

test("branch navigation stops the test terminal and restores only the destination branch's diagnostics", async () => {
  const harness = createHarness();
  await harness.emit("session_start", { reason: "startup" });
  await harness.emit("before_provider_request", { payload: { input: "private-prompt" } });
  await harness.emit("after_provider_response", { status: 200, headers: { authorization: "private-token" } });
  await harness.execute({ action: "configure", maxRecords: 2 });
  assert.deepEqual(
    harness.entries.map((entry) => entry.type === "custom" && entry.customType),
    ["pi-debug:runtime-snapshot", "pi-debug:provider-request", "pi-debug:provider-response", "pi-debug:control"],
  );
  const branch = structuredClone(harness.entries);
  await harness.execute({ action: "clear" });
  await harness.execute({ action: "start" });
  try {
    const screen = await harness.execute({ action: "send", text: "private-draft" });
    assert.match(JSON.stringify(screen.structuredContent), /private-draft/);
    harness.entries.splice(
      0,
      harness.entries.length,
      ...branch,
      customEntry("pi-debug:control", {
        version: 1,
        action: "disable",
        capturedAt: 1_000,
      }),
    );
    await harness.emit("session_tree", { oldLeafId: "old", newLeafId: "new" });
    await assert.rejects(harness.execute({ action: "screen" }), /start first/);
    const restored = await harness.execute({ action: "bundle" });
    assert.partialDeepStrictEqual(restored.structuredContent, {
      summary: { capture: { enabled: false, policy: { maxRecords: 2 }, retainedRecordCount: 1 } },
      details: { providerRequestCapture: { latest: { response: { status: 200 } } } },
    });
    assert.doesNotMatch(JSON.stringify([harness.entries, restored]), /private-(prompt|token|draft)/);
  } finally {
    await harness.execute({ action: "stop" });
  }
});

test("runtime diagnostics work without Bubblewrap, even after a failed start", async () => {
  const harness = createHarness();
  const launch = vi.spyOn(sandbox, "launch").mockImplementation(() => {
    throw new Error("bwrap unavailable");
  });
  try {
    await assert.rejects(harness.execute({ action: "start" }), /bwrap/);
    const result = await harness.execute({ sections: ["privacy"] });
    assert.partialDeepStrictEqual(result.structuredContent, { details: { privacy: { passed: true } } });
    assert.equal(launch.mock.calls.length, 1);
  } finally {
    launch.mockRestore();
    await harness.execute({ action: "stop" });
  }
});
