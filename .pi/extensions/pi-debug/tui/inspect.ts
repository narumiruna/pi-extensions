import type { AgentSession, LoadExtensionsResult } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import type { Snapshot } from "./output.js";

export const inspectionSchema = Type.Object({
  kind: Type.Literal("inspect"),
  target: Type.Literal("sandbox"),
  extensions: Type.Array(Type.Object({ name: Type.String(), loaded: Type.Boolean() })),
  commands: Type.Array(Type.String()),
  tools: Type.Array(Type.String()),
  events: Type.Array(Type.String()),
  errors: Type.Array(Type.Object({ extension: Type.Union([Type.String(), Type.Null()]), event: Type.String() })),
  screen: Type.Object({
    cols: Type.Integer(),
    rows: Type.Integer(),
    tuiMode: Type.String(),
    status: Type.String(),
    pendingReplies: Type.Integer(),
  }),
  truncated: Type.Boolean(),
});

type Inspection = Static<typeof inspectionSchema>;
type Runner = AgentSession["extensionRunner"];

export function extensionPath(name: string) {
  return `/repo/packages/${name}/src/index.ts`;
}

// On reload Pi replaces the runner and dispatches session_start in loader order.
export function inspectorFirst(result: LoadExtensionsResult): LoadExtensionsResult {
  const priority = (path: string) => Number(path === "<inline:pi-debug>");
  return { ...result, extensions: result.extensions.toSorted((a, b) => priority(b.path) - priority(a.path)) };
}

export function createInspector(selected: string[]) {
  const events: string[] = [];
  const errors: Inspection["errors"] = [];
  let truncated = false;
  let observed: Runner | undefined;
  let unsubscribe: (() => void) | undefined;

  function log(event: string) {
    events.push(event);
    if (events.length > 20) {
      truncated = true;
      events.shift();
    }
  }

  function watch(runner: Runner) {
    if (observed === runner) return;
    unsubscribe?.();
    observed = runner;
    unsubscribe = runner.onError(({ extensionPath: path, event }) => {
      errors.push({
        extension: selected.find((name) => extensionPath(name) === path) ?? null,
        event: /^[a-z_]{1,64}$/.test(event) ? event : "other",
      });
      if (errors.length > 20) {
        truncated = true;
        errors.shift();
      }
    });
  }

  function read(runner: Runner, screen: Snapshot): Inspection {
    watch(runner);
    const paths = new Set(runner.getExtensionPaths());
    const commands = runner.getRegisteredCommands().map(({ invocationName }) => invocationName);
    const tools = runner.getAllRegisteredTools().map(({ definition }) => definition.name);
    const names = (items: string[]) =>
      items
        .filter((name) => /^[\w.:-]{1,128}$/.test(name))
        .sort()
        .slice(0, 100);
    const visibleCommands = names(commands);
    const visibleTools = names(tools);
    const { cols, rows, tuiMode, status, pendingReplies } = screen;
    return {
      kind: "inspect",
      target: "sandbox",
      extensions: selected.map((name) => ({ name, loaded: paths.has(extensionPath(name)) })),
      commands: visibleCommands,
      tools: visibleTools,
      events: [...events],
      errors: [...errors],
      screen: { cols, rows, tuiMode, status, pendingReplies },
      truncated: truncated || commands.length > visibleCommands.length || tools.length > visibleTools.length,
    };
  }

  return { log, events, watch, read, close: () => unsubscribe?.() };
}
