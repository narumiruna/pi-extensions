import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { runWorktreeCommand } from "./command.js";
import { formatError, safeNotify } from "./display.js";
import { createWorktreeSettingsRuntime, settingsFilePath, type WorktreeSettingsRuntime } from "./settings.js";

interface WorktreeExtensionOptions {
  settings?: WorktreeSettingsRuntime;
  loadCommand?: () => Promise<{ runWorktreeCommand: typeof runWorktreeCommand }>;
}

export default function worktreeExtension(pi: ExtensionAPI, options: WorktreeExtensionOptions = {}): void {
  const settings = options.settings ?? createWorktreeSettingsRuntime({ path: settingsFilePath });
  const loadCommand = options.loadCommand ?? (() => import("./command.js"));
  let sessionGeneration = 0;
  let menuController = new AbortController();
  pi.registerCommand("worktree", {
    description: "Interactively manage Git worktrees and their default root",
    handler: async (args, ctx) => {
      if (args.trim()) {
        safeNotify(ctx, "/worktree does not accept arguments; run it without arguments to open the menu.", "warning");
        return;
      }
      if (!ctx.hasUI) {
        safeNotify(ctx, "/worktree requires TUI or RPC mode.", "error");
        return;
      }

      const sessionManager = ctx.sessionManager;
      const sessionSignal = menuController.signal;
      const commandSignal = ctx.signal;
      const signal = commandSignal ? AbortSignal.any([sessionSignal, commandSignal]) : sessionSignal;
      const isCurrent = () =>
        !signal.aborted && ctx.sessionManager === sessionManager && ctx.hasUI && !ctx.signal?.aborted;
      if (!isCurrent()) return;
      try {
        const command = await loadCommand();
        if (!isCurrent()) return;
        await command.runWorktreeCommand(pi, ctx, settings, { signal, isCurrent });
      } catch (error) {
        if (isCurrent()) safeNotify(ctx, formatError(error), "error");
      }
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    const generation = ++sessionGeneration;
    menuController.abort(new DOMException("Worktree session replaced", "AbortError"));
    menuController = new AbortController();
    const loaded = await settings.reload();
    if (generation !== sessionGeneration || !loaded.warning || !ctx.hasUI) return;
    ctx.ui.notify(loaded.warning, "warning");
  });
  pi.on("session_shutdown", async () => {
    sessionGeneration += 1;
    menuController.abort(new DOMException("Worktree session shut down", "AbortError"));
    await settings.flush?.();
  });
}
