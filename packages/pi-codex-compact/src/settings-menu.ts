import type { Api } from "@earendil-works/pi-ai";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { type MenuDefinition, runMenu } from "@narumitw/pi-tui-kit";
import { resolveCompactionRouteForApi } from "./model-api.js";
import {
  allowsNativeRecovery,
  type CodexCompactSettings,
  type CodexCompactSettingsRuntime,
  type CodexCompactSettingsState,
  savedCheckpointRecovery,
} from "./settings.js";
import { terminalText as safeText } from "./terminal.js";

type Screen = "main" | "settings" | "invalid";
type Action =
  | "compact-now"
  | "set-enabled"
  | "set-protocol"
  | "set-async-compaction"
  | "set-async-threshold"
  | "set-async-root-only"
  | "set-timeout"
  | "set-retries"
  | "set-retention"
  | "set-notify"
  | "set-recovery";

export interface SettingsMenuOwner {
  signal: AbortSignal;
  isCurrent(): boolean;
  onSettingsChanged?: () => void;
  isPaused?(): boolean;
  hasCheckpoint?(): boolean;
  canReplayCheckpoint?(): boolean;
}

interface CompactMenuStatus {
  model: string;
  api?: Api;
}

function recoveryChoices(state: Readonly<CodexCompactSettingsState>) {
  const policy = savedCheckpointRecovery(state);
  const cycle = ["Summarize", "Cancel"];
  if (policy) return { currentValue: policy === "summarize" ? "Summarize" : "Cancel", values: cycle };
  const currentValue = "Default (Responses only)";
  return { currentValue, values: [currentValue, ...cycle, cycle[0]] };
}

function timeoutLabel(milliseconds: number): string {
  return `${milliseconds / 60_000} min`;
}

function retentionLabel(tokens: number): string {
  return `${tokens / 1000}K tokens`;
}

function protocolLabel(protocol: CodexCompactSettings["protocol"]): string {
  switch (protocol) {
    case "auto":
      return "Auto";
    case "remote-v2":
      return "Remote V2";
    case "responses-compact":
      return "Responses Compact";
    case "context-management":
      return "Context Management (experimental)";
  }
}

export function createCodexCompactMenu(
  runtime: CodexCompactSettingsRuntime,
  options: {
    onCompactRequested?: () => void;
    onSettingsChanged?: () => void;
    status?: CompactMenuStatus;
    isPaused?: () => boolean;
    hasCheckpoint?: () => boolean;
    canReplayCheckpoint?: () => boolean;
  } = {},
): MenuDefinition<CodexCompactSettingsState, Screen, Action, ExtensionCommandContext> {
  const thresholds = new Set([1, 25, 50, 60, 65, 70, 75, 80, 85, 90, 95, 100]);
  function thresholdValues(current: number): string[] {
    thresholds.add(current);
    return [...thresholds].sort((a, b) => a - b).map((percent) => `${percent}%`);
  }

  function checkpointStatus(state: Readonly<CodexCompactSettingsState>): string[] {
    if (!state.settings.enabled || !options.hasCheckpoint?.() || options.canReplayCheckpoint?.() !== false) return [];
    const api = options.status?.api;
    if (!api || api === "pi-virtual" || resolveCompactionRouteForApi(api, state.settings).kind !== "native") {
      return ["Compaction cancels: the active checkpoint cannot replay on this model/route."];
    }
    if (!allowsNativeRecovery(state)) {
      return [
        "Compaction cancels: native recovery requires an explicit Summarize setting.",
        "Switch back or use /tree before the checkpoint.",
      ];
    }
    return [
      "On first use: try automatic plaintext transfer to a verified model.",
      "Only a confirmed issuer outage (HTTP 503) during compaction prompts in the TUI:",
      "Keep the checkpoint (default) or omit older history once. No automatic restore.",
    ];
  }

  async function update(ctx: ExtensionCommandContext, patch: Partial<CodexCompactSettings>, signal: AbortSignal) {
    try {
      await runtime.update(patch, signal);
    } catch (error) {
      if (signal.aborted) return { kind: "rejected" as const };
      ctx.ui.notify(
        `Could not save pi-codex-compact.json: ${safeText(error instanceof Error ? error.message : String(error))}`,
        "error",
      );
      return { kind: "rejected" as const };
    }
    options.onSettingsChanged?.();
    if (signal.aborted) return { kind: "rejected" as const };
    ctx.ui.notify("Responses compaction settings saved.", "info");
    return { kind: "stay" as const };
  }

  return {
    start: "main",
    screens: {
      main: ({ state }) => ({
        kind: "actions",
        title: "Responses Compaction",
        lines: [
          `Remote compaction: ${state.settings.enabled ? "On" : "Off"}`,
          `Protocol setting: ${protocolLabel(state.settings.protocol)}`,
          `Active model: ${safeText(options.status?.model ?? "none")}`,
          `Compact route: ${safeText(compactRoute(state, options.status))}`,
          ...checkpointStatus(state),
          ...(options.isPaused?.()
            ? [
                "Last observed remote operation paused after OAuth rejection; /reload retries it.",
                options.hasCheckpoint?.()
                  ? state.settings.checkpointRecovery === "cancel" || options.canReplayCheckpoint?.() === false
                    ? "Recovery: cancel compaction; preserve checkpoint history."
                    : "Recovery: checkpoint-aware summary; on failure, Pi native may lose older context. Integrity failures cancel."
                  : "Recovery: Pi native compaction.",
              ]
            : []),
        ],
        items: [
          {
            id: "compact-now",
            label: "Compact now",
            description: "Close this menu and compact the active session immediately.",
            action: "compact-now",
          },
          state.kind === "invalid"
            ? {
                id: "settings",
                label: "Settings",
                description: "Read-only until the invalid settings file is repaired.",
                to: "invalid" as const,
              }
            : { id: "settings", label: "Settings", to: "settings" as const },
          { id: "close", label: "Close", close: true },
        ],
        hint: "close",
      }),
      settings: ({ state }) => ({
        kind: "settings",
        title: "Responses Compaction Settings",
        lines: [`User settings · ${safeText(state.path)}`],
        items: [
          {
            id: "enabled",
            label: "Remote compaction",
            description: "Use a supported Responses compaction protocol.",
            currentValue: state.settings.enabled ? "On" : "Off",
            values: ["On", "Off"],
            action: "set-enabled",
          },
          {
            id: "protocol",
            label: "Protocol",
            description: "Choose a protocol. Experimental Context Management makes a normal inference request.",
            currentValue: protocolLabel(state.settings.protocol),
            values: ["Auto", "Remote V2", "Responses Compact", "Context Management (experimental)"],
            action: "set-protocol",
          },
          {
            id: "asyncCompaction",
            label: "Async compaction",
            description: "Send history early to Remote V2. Background requests can use quota even if discarded.",
            currentValue: state.settings.asyncCompaction ? "On" : "Off",
            values: ["On", "Off"],
            action: "set-async-compaction",
          },
          {
            id: "modelAsyncCompactThresholdPercent",
            label: "Async threshold",
            description: "Start at this percentage of the full context window when async compaction is on.",
            currentValue: `${state.settings.modelAsyncCompactThresholdPercent}%`,
            values: thresholdValues(state.settings.modelAsyncCompactThresholdPercent),
            action: "set-async-threshold",
          },
          {
            id: "asyncCompactionRootOnly",
            label: "Async root only",
            description: "Restrict background compaction to the main agent.",
            currentValue: state.settings.asyncCompactionRootOnly ? "On" : "Off",
            values: ["On", "Off"],
            action: "set-async-root-only",
          },
          {
            id: "checkpointRecovery",
            label: "Checkpoint recovery",
            description:
              "Summarize also enables native recovery. Recovery may cost extra, save plaintext in the session and send it to another provider. Remote fallback can lose history. Cancel keeps the checkpoint.",
            ...recoveryChoices(state),
            action: "set-recovery",
          },
          {
            id: "requestTimeoutMs",
            label: "Request timeout",
            description: "Limits async preparation or adoption, foreground compaction, and recovery separately.",
            currentValue: timeoutLabel(state.settings.requestTimeoutMs),
            values: ["2 min", "5 min", "10 min"],
            action: "set-timeout",
          },
          {
            id: "maxRetries",
            label: "Transport retries",
            description: "Retry transient provider failures before falling back to Pi.",
            currentValue: String(state.settings.maxRetries),
            values: ["0", "1", "2"],
            action: "set-retries",
          },
          {
            id: "replacementTokenBudget",
            label: "Replacement text budget",
            description: "Approximate user-history budget, or a hard limit for Context Management output.",
            currentValue: retentionLabel(state.settings.replacementTokenBudget),
            values: ["32K tokens", "64K tokens", "96K tokens", "128K tokens"],
            action: "set-retention",
          },
          {
            id: "notifyOnFallback",
            label: "Fallback notifications",
            description: "Warn when remote compaction fails and Pi native takes over.",
            currentValue: state.settings.notifyOnFallback ? "On" : "Off",
            values: ["On", "Off"],
            action: "set-notify",
          },
        ],
      }),
      invalid: ({ state }) => ({
        kind: "detail",
        title: "Codex Compact Settings · Read only",
        lines: [
          `Invalid settings file: ${safeText(state.path)}`,
          `Issue: ${safeText(state.issue ?? "unknown validation error")}`,
          "Built-in defaults are active. Repair the file and run /reload; it will not be overwritten.",
        ],
        hint: "back",
      }),
    },
    actions: {
      "compact-now": async () => {
        options.onCompactRequested?.();
        return { kind: "close" };
      },
      "set-enabled": ({ ctx, value, signal }) => update(ctx, { enabled: value === "On" }, signal),
      "set-protocol": ({ ctx, value, signal }) =>
        update(
          ctx,
          {
            protocol:
              value === "Context Management (experimental)"
                ? "context-management"
                : value === "Remote V2"
                  ? "remote-v2"
                  : value === "Responses Compact"
                    ? "responses-compact"
                    : "auto",
          },
          signal,
        ),
      "set-async-compaction": ({ ctx, value, signal }) => update(ctx, { asyncCompaction: value === "On" }, signal),
      "set-async-threshold": ({ ctx, value, signal }) =>
        update(ctx, { modelAsyncCompactThresholdPercent: Number(value?.replace(/%$/, "")) }, signal),
      "set-async-root-only": ({ ctx, value, signal }) =>
        update(ctx, { asyncCompactionRootOnly: value === "On" }, signal),
      "set-recovery": ({ ctx, value, signal }) => {
        if (value !== "Summarize" && value !== "Cancel") return { kind: "rejected" };
        return update(ctx, { checkpointRecovery: value === "Summarize" ? "summarize" : "cancel" }, signal);
      },
      "set-timeout": ({ ctx, value, signal }) =>
        update(ctx, { requestTimeoutMs: Number.parseInt(value ?? "5", 10) * 60_000 }, signal),
      "set-retries": ({ ctx, value, signal }) => update(ctx, { maxRetries: Number.parseInt(value ?? "2", 10) }, signal),
      "set-retention": ({ ctx, value, signal }) =>
        update(ctx, { replacementTokenBudget: Number.parseInt(value ?? "64", 10) * 1000 }, signal),
      "set-notify": ({ ctx, value, signal }) => update(ctx, { notifyOnFallback: value === "On" }, signal),
    },
  };
}

export async function showCodexCompactMenu(
  runtime: CodexCompactSettingsRuntime,
  ctx: ExtensionCommandContext,
  owner: SettingsMenuOwner,
): Promise<void> {
  if (ctx.mode === "rpc" && ctx.hasUI) {
    ctx.ui.notify(`Edit Responses compaction settings at ${safeText(runtime.get().path)}.`, "info");
    return;
  }
  if (ctx.mode !== "tui") {
    throw new Error("/codex-compact requires TUI or RPC UI support");
  }
  if (owner.signal.aborted || !owner.isCurrent()) return;
  let compactRequested = false;
  await runMenu(
    ctx,
    createCodexCompactMenu(runtime, {
      onCompactRequested: () => {
        compactRequested = true;
      },
      status: {
        get model() {
          return compactMenuStatus(ctx).model;
        },
        get api() {
          return ctx.model?.api;
        },
      },
      onSettingsChanged: owner.onSettingsChanged,
      isPaused: owner.isPaused,
      hasCheckpoint: owner.hasCheckpoint,
      canReplayCheckpoint: owner.canReplayCheckpoint,
    }),
    {
      getState: () => runtime.get(),
      signal: owner.signal,
      isCurrent: owner.isCurrent,
    },
  );
  if (!compactRequested || owner.signal.aborted || !owner.isCurrent()) return;
  ctx.compact({
    onError: (error) => {
      if (!owner.signal.aborted && owner.isCurrent()) {
        ctx.ui.notify(`Compaction failed: ${safeText(error.message)}`, "error");
      }
    },
  });
}

export function compactMenuStatus(ctx: ExtensionCommandContext): CompactMenuStatus {
  const model = ctx.model;
  return {
    model: model ? `${model.provider}/${model.id}` : "none",
    api: model?.api,
  };
}

function compactRoute(state: Readonly<CodexCompactSettingsState>, status: CompactMenuStatus | undefined): string {
  const route = resolveCompactionRouteForApi(status?.api, state.settings);
  if (route.kind === "native") return `Pi native (${route.reason})`;
  return route.protocol === "context-management"
    ? "Responses Context Management (experimental)"
    : route.protocol === "remote-v2"
      ? "Responses Remote V2"
      : "Responses Compact API";
}
