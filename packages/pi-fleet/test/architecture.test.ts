import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { parse } from "@babel/parser";
import { test } from "vitest";
import { FLEET_TERMINALS } from "../src/terminals/registry.js";

const modules = {
  entry: ["index.ts"],
  leaf: ["children/envelope.ts", "safe-text.ts", "terminals/registry.ts"],
  contract: [
    "children/launch-types.ts",
    "diagnostics/log-fields.ts",
    "peers/connection-types.ts",
    "pi/host-types.ts",
    "sessions/dependencies.ts",
  ],
  state: ["children/registry.ts", "messages/deferred-turns.ts"],
  operation: [
    "children/launch.ts",
    "children/readiness.ts",
    "groups/membership.ts",
    "messages/delivery.ts",
    "sessions/session-scope.ts",
  ],
  controller: ["sessions/controller.ts"],
  handoff: ["sessions/reload-handoff.ts"],
  setup: ["pi/create-session.ts"],
  host: ["pi/host.ts"],
  settings: ["pi/settings.ts"],
  log: ["diagnostics/debug-log.ts"],
  ui: [
    "children/launch-summary.ts",
    "messages/formatting.ts",
    "messages/renderer.ts",
    "pi/menu.ts",
    "pi/register.ts",
    "pi/tools.ts",
  ],
  launcher: ["children/launcher.ts", "children/pi-invocation.ts"],
  factory: ["terminals/factory.ts"],
  adapter: FLEET_TERMINALS.map((id) => `terminals/${id}.ts`),
  transport: ["peers/transport.ts"],
  socket: [
    "peers/client.ts",
    "peers/delivery-policy.ts",
    "peers/discovery.ts",
    "peers/limits.ts",
    "peers/runtime-directory.ts",
    "peers/server.ts",
    "peers/transport-io.ts",
  ],
  protocol: ["peers/protocol/index.ts"],
  invite: ["groups/invites.ts"],
  wire: [
    "peers/protocol/data.ts",
    "peers/protocol/fields.ts",
    "peers/protocol/framing.ts",
    "peers/protocol/limits.ts",
    "peers/protocol/payload-validation.ts",
    "peers/protocol/wire.ts",
  ],
};

type Role = keyof typeof modules;
const roles = new Map<string, Role>();
for (const role of Object.keys(modules) as Role[]) {
  for (const file of modules[role]) roles.set(file, role);
}

function roleOf(file: string): Role {
  const role = roles.get(file);
  assert.ok(role, `Unclassified Fleet module: ${file}`);
  return role;
}

const allowed: Record<Role, readonly (Role | "node" | "package")[]> = {
  entry: ["ui"],
  leaf: [],
  contract: ["contract", "leaf", "protocol"],
  state: ["state", "leaf", "protocol"],
  operation: ["operation", "contract", "state", "leaf", "protocol"],
  controller: ["contract", "operation", "leaf", "setup", "handoff", "host", "settings", "log", "node", "package"],
  handoff: ["state", "leaf"],
  setup: ["contract", "operation", "settings", "factory", "transport", "node", "package"],
  host: ["contract", "ui", "leaf", "package"],
  settings: ["leaf", "node", "package"],
  log: ["contract", "leaf", "node"],
  ui: ["ui", "controller", "contract", "leaf", "protocol", "settings", "package"],
  launcher: ["contract", "node", "package"],
  factory: ["adapter", "launcher", "contract", "leaf", "package"],
  adapter: ["launcher", "leaf", "node"],
  transport: ["socket", "contract", "leaf", "protocol", "node"],
  socket: ["socket", "contract", "leaf", "protocol", "node"],
  protocol: ["wire", "invite"],
  invite: ["wire", "node"],
  wire: ["wire", "node"],
};

function checkEdge(from: string, to: string, local: boolean): void {
  const edge = `${from} must not import ${to}`;
  const role = roleOf(from);
  const target = local ? roleOf(to) : to.startsWith("node:") ? "node" : "package";
  assert.ok(allowed[role].includes(target), edge);
  if (role === "adapter")
    assert.ok(to === "terminals/registry.ts" || to === "children/launcher.ts" || target === "node", edge);
  if (role === "invite") assert.ok(to === "peers/protocol/data.ts" || to === "node:crypto", edge);
  if (role === "wire" && target === "node") assert.ok(to === "node:crypto" || to === "node:util", edge);
}

function dependencies(file: string, source: string) {
  const imports = new Set<string>();
  const role = roleOf(file);
  function visit(value: unknown): void {
    if (!value || typeof value !== "object") return;
    const node = value as Record<string, unknown>;
    if (node.type === "StringLiteral" && (role === "operation" || role === "ui" || role === "controller")) {
      assert.ok(!FLEET_TERMINALS.some((id) => id === node.value), `${file} hard-codes backend ${node.value}`);
    }
    const callee = node.callee as { name?: string } | undefined;
    const requireCall = node.type === "CallExpression" && callee?.name === "require";
    const specifier = requireCall ? (node.arguments as unknown[])[0] : node.source;
    if (specifier && typeof specifier === "object" && "value" in specifier && typeof specifier.value === "string") {
      const id = specifier.value;
      const local = id.startsWith(".");
      const target = local ? posix.join(posix.dirname(file), id).replace(/\.js$/u, ".ts") : id;
      checkEdge(file, target, local);
      if (local) imports.add(target);
    } else if (requireCall || node.type === "ImportExpression") {
      assert.fail(`${file} has a non-literal module reference`);
    }
    for (const child of Object.values(node)) visit(child);
  }
  visit(parse(source, { sourceType: "module", plugins: ["typescript"], createImportExpressions: true }).program);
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
  assert.deepEqual(new Set(graph.keys()), new Set(roles.keys()));
  for (const adapter of modules.adapter) assert.ok(graph.get("terminals/factory.ts")?.has(adapter), adapter);
  assertAcyclic(graph);
});

test.each([
  ["children/registry.ts", 'import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";'],
  ["messages/deferred-turns.ts", 'export * from "../groups/membership.js";'],
  ["children/launch.ts", 'type UI = import("../pi/menu.js").FleetMenuSource;'],
  ["children/launch.ts", 'await import("../terminals/rex.js");'],
  ["children/launch.ts", 'import { readFile } from "node:fs/promises";'],
  ["children/launch.ts", 'import { FleetTransport } from "../peers/transport.js";'],
  ["children/launch.ts", 'import type { ExtensionContext } from "@earendil-works/pi-coding-agent";'],
  ["messages/delivery.ts", 'import { renderFleetMessage } from "./renderer.js";'],
  ["sessions/session-scope.ts", 'import { piHost } from "../pi/host.js";'],
  ["pi/host-types.ts", 'export * from "./host.js";'],
  ["terminals/tmux.ts", 'export { RexAdapter } from "./rex.js";'],
  ["terminals/registry.ts", 'export * from "./factory.js";'],
  ["pi/tools.ts", 'const { client } = require("../peers/client.js");'],
  ["pi/menu.ts", 'import { FleetTransport } from "../peers/transport.js";'],
  ["peers/server.ts", 'import type { FleetPeerDescription } from "./protocol/data.js";'],
  ["groups/membership.ts", 'import { INVITE_PREFIX } from "../peers/protocol/data.js";'],
  ["groups/membership.ts", 'import { parseInvite } from "./invites.js";'],
  ["groups/invites.ts", 'import { INVITE_PREFIX } from "../peers/protocol/index.js";'],
  ["groups/invites.ts", 'export * from "../peers/protocol/wire.js";'],
  ["pi/menu.ts", 'if (terminal === "zmx") attach();'],
])("rejects invalid dependency in %s: %s", (file, source) => {
  assert.throws(() => dependencies(file, source), /must not import|hard-codes backend/u);
});

test("allows the host contract and the narrow invite dependency", () => {
  dependencies("sessions/session-scope.ts", 'import type { FleetHost } from "../pi/host-types.js";');
  dependencies("groups/invites.ts", 'import { type FleetGroup, INVITE_PREFIX } from "../peers/protocol/data.js";');
});

test("rejects unclassified files and non-literal imports", () => {
  assert.throws(() => dependencies("messages/new.ts", ""), /Unclassified Fleet module/u);
  assert.throws(() => dependencies("pi/menu.ts", "await import(name);"), /non-literal module reference/u);
});

test("detects cycles through re-exports, type references and dynamic imports", () => {
  const graph = new Map([
    ["children/launch.ts", dependencies("children/launch.ts", 'export * from "./readiness.js";')],
    [
      "children/readiness.ts",
      dependencies("children/readiness.ts", 'import type { C } from "../groups/membership.js";'),
    ],
    ["groups/membership.ts", dependencies("groups/membership.ts", 'const a = import("../children/launch.js");')],
  ]);
  assert.throws(() => assertAcyclic(graph), /import cycle/u);
});
