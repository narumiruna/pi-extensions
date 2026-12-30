import assert from "node:assert/strict";
import type {
  ExtensionAPI,
  ExtensionContext,
  SlashCommandInfo,
  SourceInfo,
  ToolExposure,
} from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { findConflicts, inspectTools } from "./insights.js";
import { extractProviderRequestDiagnostic, restoreProviderRequestDiagnostic } from "./provider-request.js";
import { resolveOwningPackage } from "./snapshot.js";

vi.mock("./snapshot.js", () => ({ resolveOwningPackage: vi.fn() }));

function source(path: string, origin: SourceInfo["origin"] = "top-level"): SourceInfo {
  return { path, source: "/private/source", scope: "project", origin };
}

function tool(name: string, exposure: ToolExposure = "direct", sourceInfo = source("/private/tool.ts")) {
  return { name, exposure, sourceInfo };
}

function api(tools: ReturnType<typeof tool>[], active: string[] = [], commands: SlashCommandInfo[] = []) {
  return {
    getAllTools: () => tools,
    getActiveTools: () => active,
    getCommands: () => commands,
  } as ExtensionAPI;
}

function capture(payload: unknown) {
  return extractProviderRequestDiagnostic(payload, { requestIndex: 1, capturedAt: 10, sessionId: "session" });
}

const commandContext = {} as ExtensionContext;

test("keeps live registration, exposure, activity and nested calls separate from provider evidence", () => {
  const pi = api(
    [
      tool("pi_debug", "codemode"),
      tool("codemode", "model-only"),
      tool("read"),
      tool("late", "deferred"),
      tool("off", "hidden"),
    ],
    ["codemode", "read"],
  );
  const ctx = { tools: [{ name: "pi_debug" }, { name: "read" }, { name: "late" }] } as unknown as ExtensionContext;
  const latest = capture({
    tools: [{ name: "codemode" }, { name: "late" }],
    input: [{ type: "additional_tools", tools: [{ name: "read" }] }],
  });
  const { items, omittedCount } = inspectTools(pi, ctx, latest);
  assert.equal(omittedCount, 0);
  assert.deepEqual(
    items.map((row) => [
      row.name,
      row.registered,
      row.exposure,
      row.active,
      row.callable,
      row.lastDeclared,
      row.lastInTranscript,
    ]),
    [
      ["codemode", true, "model-only", true, false, true, null],
      ["late", true, "deferred", false, true, true, null],
      ["off", true, "hidden", false, false, false, null],
      ["pi_debug", true, "codemode", false, true, false, null],
      ["read", true, "direct", true, true, false, true],
    ],
  );
  assert.equal(inspectTools(pi, commandContext, latest, "pi_debug").items[0].callable, null);
});

test("reports observed names but never infers absence from missing, unrecognized, partial, capped or legacy records", () => {
  const pi = api([tool("missing"), tool("seen")]);
  const complete = capture({ tools: [{ name: "seen" }] });
  const partial = capture({ tools: [{ name: "seen" }, { unknown: true }] });
  const capped = capture({ tools: Array.from({ length: 201 }, (_, n) => ({ name: `tool${n}` })) });
  const legacy = restoreProviderRequestDiagnostic({ ...complete, version: 2 });
  assert.ok(legacy);
  for (const latest of [undefined, capture({}), capture({ tools: {} }), partial, capped, legacy]) {
    assert.equal(inspectTools(pi, commandContext, latest, "missing").items[0].lastDeclared, null);
  }
  assert.equal(inspectTools(pi, commandContext, partial, "seen").items[0].lastDeclared, true);
  assert.equal(inspectTools(pi, commandContext, complete, "missing").items[0].lastDeclared, false);
});

test("requires exact tool names in live and restored declaration evidence", () => {
  const pi = api([tool("read"), tool("seen")]);
  const tools = [{ name: "read\n" }, { name: "\u001b[32mread" }, { name: "seen" }];
  const live = capture({ tools, input: [{ type: "additional_tools", tools }] });
  const changed = restoreProviderRequestDiagnostic({
    ...live,
    topLevelToolNames: ["read\n", "seen"],
    transcriptToolNames: ["read\u202e", "seen"],
    topLevelToolNamesComplete: true,
    transcriptToolNamesComplete: true,
  });
  for (const record of [live, restoreProviderRequestDiagnostic(live), changed]) {
    assert.ok(record);
    assert.deepEqual(record.topLevelToolNames, ["seen"]);
    assert.deepEqual(record.transcriptToolNames, ["seen"]);
    assert.equal(record.topLevelToolNamesComplete, false);
    assert.equal(record.transcriptToolNamesComplete, false);
    const { items } = inspectTools(pi, commandContext, record);
    assert.deepEqual(
      items.map(({ lastDeclared, lastInTranscript }) => [lastDeclared, lastInTranscript]),
      [
        [null, null],
        [true, true],
      ],
    );
  }
});

test("bounds default rows but searches the whole catalog and reports unregistered names on demand", () => {
  const pi = api(Array.from({ length: 40 }, (_, i) => tool(`a${i}`)).concat(tool("z")));
  const latest = capture({ input: [{ type: "additional_tools", tools: [{ name: "gone" }] }] });
  const all = inspectTools(pi, commandContext, latest);
  assert.equal(all.items.length, 25);
  assert.equal(all.omittedCount, 16);
  assert.equal(inspectTools(pi, commandContext, latest, "z").items[0].registered, true);
  assert.deepEqual(inspectTools(pi, commandContext, latest, "gone"), {
    items: [
      {
        name: "gone",
        registered: false,
        exposure: null,
        active: false,
        callable: null,
        lastDeclared: null,
        lastInTranscript: true,
      },
    ],
    omittedCount: 0,
  });
  assert.equal(inspectTools(pi, commandContext, undefined, "unknown").items[0].registered, false);
});

test("counts independent visible entry points, not repeated registrations, hidden originals or suffix guesses", () => {
  const first = source("/private/a");
  const second = source("/private/b");
  const repeated = tool("one", "direct", first);
  const pi = api(
    [repeated, repeated, tool("same", "direct", first), tool("same", "hidden", second)],
    [],
    [
      { name: "review:1", source: "extension", sourceInfo: first },
      { name: "review:2", source: "extension", sourceInfo: second },
      { name: "one", source: "extension", sourceInfo: first },
      { name: "one", source: "extension", sourceInfo: first },
      { name: "shared", source: "extension", sourceInfo: first },
      { name: "shared", source: "prompt", sourceInfo: second },
    ],
  );
  assert.deepEqual(findConflicts(pi).items, [
    { kind: "tool", name: "same", count: 2 },
    { kind: "command", name: "shared", count: 2 },
  ]);
  assert.equal(inspectTools(pi, commandContext, undefined, "same").items[0].exposure, null);
  assert.deepEqual(findConflicts(api([])).items, []);
});

test("distinguishes versions and installation roots without counting multiple files in a package twice", () => {
  const pkg = (path: string) => source(path, "package");
  vi.mocked(resolveOwningPackage).mockImplementation((path) => {
    if (path.startsWith("/unknown/")) return null;
    return {
      name: "@demo/pkg",
      version: path.startsWith("/private-b/") ? "2.0.0" : "1.0.0",
      root: path.slice(0, path.lastIndexOf("/")),
    };
  });
  const pi = api(
    [
      tool("one", "direct", pkg("/private-a/a")),
      tool("two", "direct", pkg("/private-a/b")),
      tool("three", "direct", pkg("/private-b/c")),
    ],
    [],
    [
      { name: "check", source: "extension", sourceInfo: pkg("/private-c/c") },
      { name: "unknown", source: "extension", sourceInfo: pkg("/unknown/d") },
    ],
  );
  const conflicts = findConflicts(pi);
  assert.deepEqual(conflicts.items, [
    { kind: "packageVersions", name: "@demo/pkg", count: 2 },
    { kind: "packageSources", name: "@demo/pkg", count: 3 },
  ]);
  assert.doesNotMatch(JSON.stringify(conflicts), /private|unknown/);
});

test("does not leak path-like names, source references or controls, and labels omitted conflicts", () => {
  const names = ["/private/a", "C:\\private\\b", "file:private", "../private", "bad\u001b[31mprivate"];
  const tools = [...names, ...Array.from({ length: 23 }, (_, i) => `extra${i}`)].flatMap((name) => [
    tool(name, "direct", source("/private/a")),
    tool(name, "direct", source("/private/b")),
  ]);
  const pi = api(tools);
  const conflicts = findConflicts(pi);
  assert.equal(conflicts.items.length, 25);
  assert.equal(conflicts.omittedCount, 3);
  assert.doesNotMatch(JSON.stringify(conflicts), /private|001b/);
  for (const name of names) {
    assert.equal(inspectTools(pi, commandContext, undefined, name).items[0].name, "[redacted]");
  }
});
