import assert from "node:assert/strict";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionToolContext,
  SessionEntry,
  ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";
import piDebug from "./index.js";

interface RegisteredCommand {
  description: string;
  getArgumentCompletions(prefix: string): Array<{ value: string; label: string }> | null;
  handler(args: string, ctx: ExtensionCommandContext): Promise<void>;
}

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;

export function customEntry(customType: string, data: unknown): SessionEntry {
  return {
    type: "custom",
    id: `${customType}-${Math.random()}`,
    parentId: null,
    timestamp: new Date(0).toISOString(),
    customType,
    data,
  };
}

export function createHarness(options: { extraToolCount?: number; modelApi?: string; provider?: string } = {}) {
  let currentTime = 1_000;
  const handlers = new Map<string, Handler[]>();
  const tools: (ToolDefinition & { outputSchema: TSchema })[] = [];
  const commands = new Map<string, RegisteredCommand>();
  const entries: SessionEntry[] = [];
  const notifications: string[] = [];
  const extraTools = Array.from({ length: options.extraToolCount ?? 0 }, (_, index) => ({
    name: `extra_tool_${index}`,
    description: "x".repeat(4_000),
    parameters: { type: "object", description: "x".repeat(4_000) },
    promptGuidelines: [],
    sourceInfo: {
      path: `/very/long/${"p".repeat(800)}/${index}/index.ts`,
      source: `npm:@example/extension-${index}`,
      scope: "user",
      origin: "package",
    },
  }));
  const builtinRead = {
    name: "read",
    description: "Read files",
    parameters: { type: "object" },
    promptGuidelines: [],
    sourceInfo: {
      path: "<builtin:read>",
      source: "builtin",
      scope: "temporary",
      origin: "top-level",
    },
  };
  const pi = {
    registerTool(tool: ToolDefinition & { outputSchema: TSchema }) {
      tools.push(tool);
    },
    registerCommand(name: string, command: RegisteredCommand) {
      commands.set(name, command);
    },
    on(event: string, handler: Handler) {
      handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    },
    appendEntry(customType: string, data: unknown) {
      entries.push(customEntry(customType, data));
    },
    getThinkingLevel() {
      return "high";
    },
    getActiveTools() {
      return ["read", ...extraTools.map(({ name }) => name)];
    },
    getAllTools() {
      return [
        builtinRead,
        ...tools.map((tool) => ({
          ...tool,
          sourceInfo: {
            path: "/home/alice/private-extension/index.ts",
            source: "/home/alice/private-extension",
            scope: "project",
            origin: "package",
          },
        })),
        ...extraTools,
      ];
    },
    getCommands() {
      return [...commands.entries()].map(([name, command]) => ({
        name,
        description: command.description,
        source: "extension",
        sourceInfo: {
          path: "/home/alice/private-extension/index.ts",
          source: "/home/alice/private-extension",
          scope: "project",
          origin: "package",
        },
      }));
    },
  } as unknown as ExtensionAPI;
  const sessionManager = {
    getSessionId: () => "session-1",
    getBranch: () => entries,
    getLeafEntry: () => entries.at(-1),
  } as unknown as ExtensionContext["sessionManager"];
  const context = {
    mode: "tui",
    hasUI: true,
    model: {
      provider: options.provider ?? "openai",
      id: "gpt-test",
      api: options.modelApi ?? "openai-responses",
    },
    sessionManager,
    ui: {
      notify(message: string) {
        notifications.push(message);
      },
    },
  } as unknown as ExtensionCommandContext & ExtensionToolContext;
  piDebug(pi, () => currentTime);
  const tool = tools.find(({ name }) => name === "pi_debug");
  assert.ok(tool);
  const command = commands.get("runtime-diagnostics");
  assert.ok(command);

  return {
    entries,
    tools,
    notifications,
    context,
    tool,
    command,
    execute(args: Record<string, unknown>, signal?: AbortSignal) {
      return tool.execute("call", args, signal, undefined, context);
    },
    setTime(value: number) {
      currentTime = value;
    },
    async emit(event: string, payload: unknown) {
      for (const handler of handlers.get(event) ?? []) await handler(payload, context);
    },
  };
}
