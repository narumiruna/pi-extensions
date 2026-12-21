import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { parse } from "@babel/parser";
import { test } from "vitest";
import { FLEET_TERMINALS } from "../src/terminal.js";

const shared = new Set(["protocol.ts", "terminal.ts", "launch-envelope.ts", "text.ts"]);
const transport = (file: string) =>
  file.startsWith("transport/") || ["transport-io.ts", "runtime-directory.ts"].includes(file);
const ui = (file: string) =>
  file.startsWith("presentation/") || ["menu.ts", "tools.ts", "pi-fleet.ts", "renderer.ts"].includes(file);

function checkEdge(from: string, to: string): void {
  const edge = `${from} must not import ${to}`;
  if (to.startsWith("terminals/")) assert.equal(from, "launch-runtime.ts", edge);
  if (to.startsWith("protocol/")) assert.ok(from === "protocol.ts" || from.startsWith("protocol/"), edge);
  if (transport(to)) assert.ok(from === "transport.ts" || transport(from), edge);
  if (to.startsWith("application/"))
    assert.ok(from.startsWith("application/") || from === "bootstrap.ts" || from === "fleet-controller.ts", edge);
  if (to.startsWith("domain/"))
    assert.ok(from.startsWith("application/") || from.startsWith("domain/") || from === "reload-handoff.ts", edge);
  if (from.startsWith("application/") || from.startsWith("ports/") || from.startsWith("domain/")) {
    const allowed =
      shared.has(to) || to.startsWith("ports/") || to.startsWith("domain/") || to.startsWith("application/");
    assert.ok(allowed, edge);
    if (from.startsWith("domain/")) assert.ok(!to.startsWith("ports/"), edge);
  }
  if (from.startsWith("terminals/"))
    assert.ok(to === "terminal.ts" || to === "launcher.ts" || to.startsWith("node:"), edge);
  if (from.startsWith("protocol/") || from === "protocol.ts")
    assert.ok(to.startsWith("protocol/") || to === "node:crypto" || to === "node:util", edge);
  if (from === "transport.ts" || transport(from))
    assert.ok(transport(to) || to.startsWith("ports/") || to.startsWith("node:") || shared.has(to), edge);
  if (ui(from))
    assert.ok(
      !["transport.ts", "bootstrap.ts", "launch-runtime.ts", "launcher.ts", "pi-invocation.ts"].includes(to),
      edge,
    );
  if (shared.has(from) && from !== "protocol.ts") assert.fail(edge);
}

function dependencies(file: string, source: string) {
  const imports = new Set<string>();
  function visit(value: unknown): void {
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (
      node.type === "StringLiteral" &&
      (file.startsWith("application/") || ui(file) || file === "fleet-controller.ts")
    ) {
      assert.ok(!FLEET_TERMINALS.some((id) => id === node.value), `${file} hard-codes backend ${node.value}`);
    }
    const callee = node.callee as { name?: string } | undefined;
    const requireCall = node.type === "CallExpression" && callee?.name === "require";
    const specifier = requireCall ? (node.arguments as unknown[])[0] : node.source;
    if (specifier && typeof specifier === "object" && "value" in specifier && typeof specifier.value === "string") {
      const id = specifier.value;
      const target = id.startsWith(".") ? posix.join(posix.dirname(file), id).replace(/\.js$/u, ".ts") : id;
      checkEdge(file, target);
      if (id.startsWith(".")) imports.add(target);
    } else if (requireCall || node.type === "ImportExpression") {
      assert.fail(`${file} has a non-literal module reference`);
    }
    for (const child of Object.values(node)) visit(child);
  }
  visit(parse(source, { sourceType: "module", plugins: ["typescript"] }).program);
  return imports;
}

function assertAcyclic(graph: Map<string, Set<string>>) {
  const done = new Set<string>();
  const active = new Set<string>();
  function visit(file: string) {
    if (done.has(file)) return;
    assert.ok(!active.has(file), `import cycle: ${[...active, file].join(" -> ")}`);
    active.add(file);
    const edges = graph.get(file);
    assert.ok(edges, `unresolved module: ${file}`);
    for (const dependency of edges) visit(dependency);
    active.delete(file);
    done.add(file);
  }
  for (const file of graph.keys()) visit(file);
}

test("all Fleet source modules respect dependency direction, public entries and adapter isolation", () => {
  const root = new URL("../src/", import.meta.url);
  const graph = new Map<string, Set<string>>();
  for (const path of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    const file = path.replaceAll("\\", "/");
    if (file.endsWith(".ts")) graph.set(file, dependencies(file, readFileSync(new URL(file, root), "utf8")));
  }
  for (const id of FLEET_TERMINALS) assert.ok(graph.get("launch-runtime.ts")?.has(`terminals/${id}.ts`), id);
  assertAcyclic(graph);
});

test.each([
  ["domain/example.ts", 'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";'],
  ["domain/example.ts", 'export * from "../application/membership.js";'],
  ["application/example.ts", 'type UI = import("../menu.js").FleetMenuSource;'],
  ["application/example.ts", 'await import("../terminals/rex.js");'],
  ["application/example.ts", 'import {readFile} from "node:fs/promises";'],
  ["application/example.ts", 'import {FleetTransport} from "../transport.js";'],
  ["terminals/tmux.ts", 'export { RexAdapter } from "./rex.js";'],
  ["tools.ts", 'const {client} = require("./transport/client.js");'],
  ["transport/server.ts", 'import type { FleetPeerDescription } from "../protocol/data.js";'],
  ["menu.ts", 'if (terminal === "zmx") attach();'],
])("rejects invalid dependency in %s: %s", (file, source) => {
  assert.throws(() => dependencies(file, source), /must not import|hard-codes backend/u);
});

test("detects cycles through re-exports, type references and dynamic imports", () => {
  const graph = new Map([
    ["application/a.ts", dependencies("application/a.ts", 'export * from "./b.js";')],
    ["application/b.ts", dependencies("application/b.ts", 'import type { C } from "./c.js";')],
    ["application/c.ts", dependencies("application/c.ts", 'const a=import("./a.js");')],
  ]);
  assert.throws(() => assertAcyclic(graph), /import cycle/u);
});
