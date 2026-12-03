import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const TOOL_NAME = "pi_sync_debug";
type DebugOwner = { owner: { root: string }; controller: AbortController };

export function registerPiSyncDebug<Owner extends DebugOwner>(
  pi: ExtensionAPI,
  getOwner: (ctx: ExtensionContext) => Owner | undefined,
  run: <T>(owner: Owner, ctx: ExtensionContext, action: (ctx: ExtensionContext) => Promise<T>) => Promise<T>,
) {
  pi.registerTool({
    name: TOOL_NAME,
    label: "Pi Sync debug",
    description:
      "Read the latest sanitized Pi Sync check from the local log (latest), or read configured remote storage without confirmation to return a fresh sanitized summary (recheck). Does not publish or apply files.",
    parameters: Type.Object({ action: StringEnum(["latest", "recheck"]) }, { additionalProperties: false }),
    defaultActive: false,
    exposure: "direct",
    executionMode: "sequential",
    async execute(_id, { action }, toolSignal, _update, ctx) {
      const owner = ctx.hasUI && (ctx.mode === "tui" || ctx.mode === "rpc") ? getOwner(ctx) : undefined;
      if (!owner) throw new Error("Pi Sync debug requires an interactive session started with Debug mode on.");
      const sessionSignal = owner.controller.signal;
      const signal = toolSignal ? AbortSignal.any([sessionSignal, toolSignal]) : sessionSignal;
      const validate = () => {
        signal.throwIfAborted();
        if (getOwner(ctx) !== owner) throw new Error("Pi Sync session was replaced.");
      };
      validate();
      const { executeDebugTool } = await import("./debug-tool-execution.js").catch(() => {
        validate();
        throw new Error("Pi Sync debug could not load.");
      });
      validate();
      return run(owner, ctx, (owned) => executeDebugTool(action, owned, owner.owner.root, signal, validate));
    },
  });

  return (enabled: boolean) => {
    const active = pi.getActiveTools();
    if (active.includes(TOOL_NAME) === enabled) return;
    pi.setActiveTools(enabled ? [...active, TOOL_NAME] : active.filter((name) => name !== TOOL_NAME));
  };
}
