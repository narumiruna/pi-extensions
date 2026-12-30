import assert from "node:assert/strict";
import { test } from "vitest";
import { createHarness, customEntry } from "../test-harness.js";
import { PROVIDER_REQUEST_ENTRY_TYPE } from "./capture-state.js";
import { extractProviderRequestDiagnostic, restoreProviderRequestDiagnostic } from "./provider-request.js";

function setup() {
  const harness = createHarness();
  async function report(args: Record<string, unknown>) {
    const response = await harness.execute(args);
    assert.equal(response.content[0].type, "text");
    const result = JSON.parse(response.content[0].text);
    assert.deepEqual(response.structuredContent, result);
    return result;
  }
  return { ...harness, report };
}

test("selects runtime checkpoints across reload by branch entry ID, not time or array position", async () => {
  const { report, emit, context, entries } = setup();
  await emit("session_start", {});
  const checkpoint = async () => (await report({ action: "checkpoint" })).summary.checkpointId;
  const first = await checkpoint();
  assert.ok(context.model);
  context.model.id = "second-model";
  const second = await checkpoint();
  const third = await checkpoint();
  assert.notEqual(first, second);
  assert.notEqual(second, third);
  await emit("session_start", { reason: "reload" });
  const compare = (from: string, to: string) => report({ action: "compare", pair: { kind: "runtime", from, to } });
  const { comparison } = (await compare(second, first)).details.timeline;
  assert.partialDeepStrictEqual(comparison, {
    fromId: second,
    toId: first,
    fromCapturedAt: 1000,
    toCapturedAt: 1000,
    modelChanged: true,
  });
  assert.equal((await compare(second, third)).details.timeline.comparison.modelChanged, false);
  const all = (await report({ action: "compare" })).details.timeline;
  assert.equal(all.comparison.fromId, all.recentRuntimeRecords[0].id);
  assert.equal(all.comparison.toId, all.recentRuntimeRecords.at(-1).id);
  assert.equal(all.recentRuntimeRecords.filter(({ reason }: { reason: string }) => reason === "checkpoint").length, 3);
  const count = entries.length;
  await assert.rejects(compare(first, first), /different records/);
  await assert.rejects(compare("unknown", first), /active branch/);
  assert.equal(entries.length, count);
  entries.length = 0;
  await emit("session_tree", {});
  await assert.rejects(compare(second, first), /active branch/);
  const old = await checkpoint();
  for (let index = 0; index < 20; index++) await checkpoint();
  await assert.rejects(compare(old, await checkpoint()), /expired/);
});

test("compares arbitrary retained requests in directed order and never substitutes pruned indexes", async () => {
  const { report, emit, entries } = setup();
  await emit("session_start", {});
  for (const name of ["read", "edit", "bash", "write"]) {
    await emit("before_provider_request", { payload: { tools: [{ name }] } });
    await emit("after_provider_response", { status: 200 });
  }
  const { recent } = (await report({ action: "show" })).details.providerRequestCapture;
  const pair = { kind: "provider", from: recent[2].id, to: recent[1].id };
  const compare = () => report({ action: "compare", pair });
  assert.partialDeepStrictEqual((await compare()).details.providerRequestCapture.comparison, {
    fromRequestIndex: 3,
    toRequestIndex: 2,
    topLevelTools: { added: ["edit"], removed: ["bash"] },
  });
  const before = entries.length;
  await assert.rejects(report({ action: "clear", pair }), /pair requires compare/);
  await assert.rejects(report({ action: "disable", toolName: "read" }), /toolName requires status/);
  await assert.rejects(report({ action: "compare", pair: { ...pair, from: 3 } }), /Invalid pi_debug/);
  assert.equal(entries.length, before);
  await report({ action: "configure", maxRecords: 2 });
  await assert.rejects(compare(), /expired/);
  assert.partialDeepStrictEqual((await report({ action: "compare" })).details.providerRequestCapture.comparison, {
    fromRequestIndex: 3,
    toRequestIndex: 4,
  });
  await report({ action: "clear" });
  await assert.rejects(compare(), /expired/);
});

test("keeps legacy tool totals readable but does not mix measurement methods or infer exact names", async () => {
  const { report, emit, entries, command, context, notifications } = setup();
  const tools = [{ type: "function", name: "read" }];
  const payload = { tools: [], input: [{ type: "additional_tools", tools }] };
  const legacy = {
    version: 3,
    requestIndex: 1,
    capturedAt: 900,
    sessionId: "session-1",
    provider: "openai",
    model: "gpt-test",
    planModeMarkerPresent: false,
    requestBytes: Buffer.byteLength(JSON.stringify(payload)),
    toolDefinitionBytes: 2,
    topLevelToolNames: [],
    transcriptToolNames: ["read"],
    responseTelemetry: "unavailable",
    response: null,
  };
  entries.push(customEntry(PROVIDER_REQUEST_ENTRY_TYPE, legacy));
  await emit("session_start", {});
  const old = await report({ toolName: "read" });
  await command.handler("status", context);
  assert.match(notifications.at(-1) ?? "", /provider-visible: unknown/);
  await emit("before_provider_request", { payload });
  const shown = (await report({ action: "show" })).details.providerRequestCapture;
  const expanded = 2 + Buffer.byteLength(JSON.stringify(tools));
  assert.equal(shown.recent[0].toolDefinitionBytes, 2);
  assert.equal(shown.latest.toolDefinitionBytes, expanded);
  assert.equal(shown.comparison.requestBytesDelta, 0);
  assert.equal(shown.comparison.toolDefinitionBytesDelta, null);
  assert.equal(shown.performance.toolDefinitionBytes, null);
  assert.equal(old.summary.tools.providerVisibleCount, null);
  assert.partialDeepStrictEqual(old.details.tools.visibility.items[0], { lastDeclared: null, lastInTranscript: null });

  await emit("session_start", { reason: "reload" });
  await emit("before_provider_request", { payload });
  await report({ action: "configure", maxRecords: 2 });
  const current = (await report({ action: "show" })).details.providerRequestCapture;
  assert.equal(current.comparison.toolDefinitionBytesDelta, 0);
  assert.equal(current.performance.toolDefinitionBytes, 2 * expanded);
  await emit("before_provider_request", { payload: { tools: [] } });
  await command.handler("status", context);
  assert.match(notifications.at(-1) ?? "", /provider-visible: 0/);
});

test("does not substitute a new branch's request with a reused request index", async () => {
  const { report, emit, entries } = setup();
  await emit("session_start", {});
  const capture = (name: string) => emit("before_provider_request", { payload: { tools: [{ name }] } });
  const latest = async () => (await report({ action: "latest" })).details.providerRequestCapture.latest;
  await capture("first");
  const a = await latest();
  const shared = entries.length;
  await capture("second");
  const b = await latest();
  assert.ok(a.id && b.id);
  const pair = { kind: "provider", from: a.id, to: b.id };
  const compare = () => report({ action: "compare", pair });
  await emit("session_start", { reason: "reload" });
  assert.equal((await compare()).details.providerRequestCapture.comparison.toRequestIndex, 2);
  entries.length = shared;
  await emit("session_tree", {});
  await capture("replacement");
  assert.equal((await latest()).requestIndex, b.requestIndex);
  await assert.rejects(compare(), /active branch/);
});

test("does not infer removals from displaced provider, transcript or runtime names", async () => {
  const { report, emit, entries } = setup();
  const names = Array.from({ length: 200 }, (_, i) => ({ name: `tool_${i}` }));
  for (const tools of [names, [{ name: "a" }, ...names]]) {
    await emit("before_provider_request", { payload: { tools, messages: [{ role: "system", tools }] } });
  }
  const comparison = (await report({ action: "compare" })).details.providerRequestCapture.comparison;
  assert.equal(comparison.topLevelTools.removed, null);
  assert.equal(comparison.transcriptTools.removed, null);
  const original = entries.find((entry) => entry.type === "custom" && entry.customType === "pi-debug:runtime-snapshot");
  assert.ok(original?.type === "custom");
  entries.push({
    ...original,
    id: "incomplete",
    data: {
      ...(original.data as object),
      tools: {
        active: ["a"],
        inactive: [],
        unknownActive: [],
        configuredCount: 201,
        activeCount: 200,
        inactiveCount: 1,
        omittedCount: 1,
      },
    },
  });
  const runtime = (await report({ action: "compare" })).details.timeline.comparison;
  assert.equal(runtime.activeTools.removed, null);
  assert.equal(runtime.inactiveTools.removed, null);
});

test("recognizes native Anthropic and Pi Messages transcript declarations but retains no content", async () => {
  const { report, emit } = setup();
  for (const payload of [
    {
      tools: [],
      messages: [
        {
          role: "system",
          content: [
            {
              type: "tool_addition",
              tool: { type: "tool_definition", definition: { name: "read", description: "private-native" } },
            },
          ],
        },
      ],
    },
    {
      context: {
        messages: [
          { role: "system", toolsAdded: [{ name: "read", description: "private-native" }], content: "private-native" },
        ],
      },
    },
  ]) {
    await emit("before_provider_request", { payload });
    const result = await report({ toolName: "read", sections: ["provider"] });
    assert.equal(result.details.tools.visibility.items[0].lastInTranscript, true);
    const definition = { name: "read", description: "private-native" };
    const expected = payload.context ? JSON.stringify([definition]) : `[]${JSON.stringify(definition)}`;
    assert.equal(result.details.providerRequestCapture.latest.toolDefinitionBytes, Buffer.byteLength(expected));
    assert.doesNotMatch(JSON.stringify(result), /private-native|active-tools-not-provider-visible/);
  }
});

test("distinguishes absent declarations from malformed, partial, capped and historical tool lists", async () => {
  const { report, emit } = setup();
  async function lastDeclared() {
    const result = await report({ toolName: "pi_debug" });
    assert.equal(result.details.tools.catalog.length, 1);
    const { items } = result.details.tools.visibility;
    assert.equal(items.length, 1);
    assert.partialDeepStrictEqual(items[0], {
      name: "pi_debug",
      registered: true,
      exposure: "codemode",
      active: false,
    });
    return items[0].lastDeclared;
  }
  assert.equal(await lastDeclared(), null);
  await emit("before_provider_request", {
    payload: { tools: [{ name: "read" }], messages: [{ tools: [{ name: "pi_debug" }] }] },
  });
  assert.equal(await lastDeclared(), false);
  await emit("session_tree", {});
  assert.equal(await lastDeclared(), false);
  await emit("before_provider_request", { payload: { tools: [{ type: "unknown" }] } });
  assert.equal(await lastDeclared(), null);
  await emit("before_provider_request", { payload: { tools: [{ name: "pi_debug" }] } });
  assert.equal(await lastDeclared(), true);
  const identity = { requestIndex: 1, capturedAt: 0, sessionId: "1" };
  const declarations = Array.from({ length: 201 }, (_, i) => ({ name: `tool${i}` }));
  const capped = extractProviderRequestDiagnostic({ tools: declarations }, identity);
  assert.equal(capped.topLevelToolNames.length, 200);
  assert.equal(capped.topLevelToolNamesComplete, false);
  for (const payload of [
    {},
    { tools: null },
    { tools: [{ name: "x".repeat(140) }] },
    { tools: [{ name: "ns", tools: [] }] },
  ]) {
    assert.equal(extractProviderRequestDiagnostic(payload, identity).topLevelToolNamesComplete, false);
  }
  for (const payload of [
    { tools: [] },
    { config: { tools: [{ functionDeclarations: [{ name: "a" }] }] } },
    { toolConfig: { tools: [{ toolSpec: { name: "b" } }] } },
  ]) {
    assert.equal(extractProviderRequestDiagnostic(payload, identity).topLevelToolNamesComplete, true);
  }
  assert.equal(
    restoreProviderRequestDiagnostic({ ...capped, topLevelToolNamesComplete: undefined })?.topLevelToolNamesComplete,
    false,
  );
  assert.equal(
    restoreProviderRequestDiagnostic({ ...capped, topLevelToolNamesComplete: true, topLevelToolNames: ["bad\n"] })
      ?.topLevelToolNamesComplete,
    false,
  );
});

test("does not infer a missing tool from a transcript with only changed names", async () => {
  const { report, emit } = setup();
  const missing = async () =>
    (await report({})).findings?.some(({ code }: { code: string }) => code === "active-tools-not-provider-visible") ??
    false;
  await emit("before_provider_request", { payload: { tools: [], messages: [{ tools: [{ name: "read\n" }] }] } });
  assert.equal(await missing(), false);
  await emit("session_tree", {});
  assert.equal(await missing(), false);
  await emit("before_provider_request", { payload: { tools: [] } });
  await emit("session_tree", {});
  assert.equal(await missing(), true);
});

test("a targeted visibility query searches beyond the ordinary catalog limit", async () => {
  const harness = createHarness({ extraToolCount: 210 });
  const report = await harness.execute({ toolName: "pi_debug" });
  assert.partialDeepStrictEqual(report.structuredContent, {
    details: {
      tools: {
        catalog: [{ name: "pi_debug", source: { scope: "project" } }],
        visibility: { items: [{ name: "pi_debug", registered: true }] },
      },
    },
  });
});

test("joins header, first text, tool and agent events without retaining input or output", async () => {
  const { report, emit, entries, setTime } = setup();
  await emit("session_start", {});
  await emit("agent_start", {});
  await emit("before_provider_request", { payload: { input: "private-input" } });
  setTime(1100);
  await emit("after_provider_response", { status: 200 });
  setTime(1150);
  await emit("message_update", { assistantMessageEvent: { type: "text_delta", delta: "private-output" } });
  await emit("tool_execution_start", { toolCallId: "private-id", toolName: "read", args: { path: "private-path" } });
  await emit("tool_execution_end", {
    toolCallId: "private-id",
    toolName: "read",
    durationMs: 14,
    result: "private-result",
  });
  setTime(1200);
  await emit("agent_end", {});
  const bundle = await report({ action: "bundle" });
  assert.partialDeepStrictEqual(bundle.details.performance, {
    latestRequest: { responseHeaderLatencyMs: 100, firstTextMs: 150 },
    latestAgentDurationMs: 200,
    slowestTool: { toolName: "read", durationMs: 14 },
  });
  assert.equal(bundle.details.timeline.events.recent.at(-1).type, "agent_end");
  assert.doesNotMatch(JSON.stringify([entries, bundle]), /private-(input|output|id|path|result)/);
  await report({ action: "configure", maxRecords: 1 });
  await report({ action: "configure", maxRecords: 64 });
  const retained = (await report({ sections: ["timeline"] })).details.timeline.events.recent;
  assert.equal(retained.length, 1);
  assert.equal(retained[0].type, "agent_end");
  await report({ action: "disable" });
  await emit("agent_start", {});
  await report({ action: "enable" });
  const timeline = async () => (await report({ sections: ["timeline"] })).details.timeline.events.recent;
  assert.deepEqual(await timeline(), []);
  for (const reset of ["clear", "session_tree", "session_shutdown"]) {
    await emit("agent_start", {});
    assert.equal((await timeline()).length, 1);
    if (reset === "clear") await report({ action: "clear" });
    else await emit(reset, {});
    assert.deepEqual(await timeline(), []);
  }
});
