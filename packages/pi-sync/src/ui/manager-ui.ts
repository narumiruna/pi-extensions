import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { type ActionMenuItem, defineMenu, type MenuDefinition, runMenu } from "@narumitw/pi-tui-kit";
import { loadConfig, loadSettingsConfig, syncCheckConfigFingerprint } from "../settings/config.js";
import { operationBlocksChanges } from "../state/operation-availability.js";
import { captureMutationOwner } from "../sync/sync-local.js";
import { type RunRoute, runCancellableOperation } from "./cancellable-operation.js";
import {
  attentionMainMenuItems,
  blockedSyncMenuItem,
  type SyncManagerAttentionOptions,
  showManagerAttention,
} from "./manager-attention.js";
import { recoverSyncAccess } from "./manager-recovery.js";
import { dispatchManagerResult } from "./manager-result-dispatcher.js";
import { describeManagerState } from "./manager-state.js";
import { showSyncSettings } from "./settings-ui.js";
import { showSyncSetupManager } from "./setup/setup-actions.js";
import { showSetupSwitcher } from "./setup/setup-switcher.js";
import { showStorageConnections } from "./storage-connections-ui.js";
import { observationMatchesConfig } from "./sync-attention.js";
import { safeTerminalText } from "./terminal-text.js";

export async function showSyncManager(
  ctx: ExtensionCommandContext,
  runRoute: RunRoute,
  sessionSignal?: AbortSignal,
  options: SyncManagerAttentionOptions & {
    needsDaemonRecovery?: () => boolean;
  } = {},
): Promise<void> {
  if (!ctx.hasUI) {
    await runRoute("help");
    return;
  }
  const validateOwner = captureMutationOwner(ctx, sessionSignal);
  const isCurrent = () => {
    try {
      validateOwner();
      return true;
    } catch {
      return false;
    }
  };
  type Screen = "main";
  type Action =
    | "activate"
    | "review-attention"
    | "sync"
    | "switch"
    | "settings"
    | "pull"
    | "push"
    | "diff"
    | "setups"
    | "connections"
    | "history"
    | "conflicts"
    | "recover"
    | "daemon-recovery"
    | "refresh"
    | "help"
    | "init";
  interface State {
    manager: Awaited<ReturnType<typeof describeManagerState>>;
  }
  const directionalAction = async (direction: "push" | "pull", state: State, signal: AbortSignal) => {
    const review = state.manager.configReview;
    if (!review) return { kind: "stay" as const };
    const run = (intent: "reject-conflicts" | "review-force") =>
      runCancellableOperation(
        ctx,
        intent === "review-force"
          ? `Preparing Force ${direction} preview…`
          : direction === "push"
            ? "Pushing to remote…"
            : "Pulling from remote…",
        direction,
        runRoute,
        {
          commitAware: true,
          cancelAcrossDialogs: intent === "review-force",
          cancelledMessage: direction === "push" ? "Push cancellation requested." : "Pull cancellation requested.",
          target: review.setupName,
          directional: { fingerprint: review.fingerprint, intent },
          signal,
          isCurrent,
        },
      );
    let result = await run("reject-conflicts");
    if (signal.aborted || !isCurrent()) return { kind: "close" as const };
    if (result.kind === "destination-conflict") {
      const choice = await showDirectionalConflict(
        menuContext,
        direction,
        review.setupName,
        signal,
        isCurrent,
        async (diffSignal) => {
          if (!(await matchesManagerReview(review.fingerprint, diffSignal))) {
            return { kind: diffSignal.aborted || !isCurrent() ? "close" : "back" };
          }
          return reviewDifferences(review, diffSignal);
        },
      );
      if (signal.aborted || !isCurrent() || choice === "close") return { kind: "close" as const };
      if (choice === "back") return { kind: "stay" as const };
      if (!(await matchesManagerReview(review.fingerprint, signal)))
        return { kind: signal.aborted || !isCurrent() ? ("close" as const) : ("stay" as const) };
      result = await run("review-force");
      if (signal.aborted || !isCurrent()) return { kind: "close" as const };
    }
    const done =
      result.kind === "closed" ||
      (result.kind === "completed" && result.outcome === "applied") ||
      (result.kind === "failed" && options.needsDaemonRecovery?.());
    return done ? { kind: "close" as const } : { kind: "stay" as const };
  };
  const menuItems = (manager: State["manager"]) => {
    const attentionItems = attentionMainMenuItems(manager);
    const managerItems = manager.actions.map((label) => blockedSyncMenuItem(label, manager) ?? syncMainMenuItem(label));
    const operationFirst = manager.operation !== undefined && manager.operation.kind !== "free";
    return operationFirst ? [...managerItems, ...attentionItems] : [...attentionItems, ...managerItems];
  };
  const menu: MenuDefinition<State, Screen, Action, ExtensionCommandContext> = defineMenu<
    State,
    Screen,
    Action,
    ExtensionCommandContext
  >({
    start: "main",
    screens: {
      main: ({ state: { manager } }) => {
        const [title = "Manage sync", ...lines] = manager.title.split("\n");
        const setupName = ctx.mode === "tui" ? manager.configReview?.setupName : undefined;
        const setup = setupName === undefined ? undefined : safeTerminalText(setupName);
        const setupInHeading = setup !== undefined && lines[0] === `Current sync setup: ${setup}`;
        return {
          kind: "choice",
          title: setupInHeading ? `${title} · ${setup}` : title,
          lines: setupInHeading ? lines.slice(1) : lines,
          items: menuItems(manager).map((item) => ({
            id: item.id,
            label: ctx.mode === "tui" && item.id === "sync" ? "Sync…" : item.label,
            details: [item.description ?? "Review synced content."],
            disabled: item.disabled,
            disabledReason: item.disabledReason,
          })),
          action: "activate",
          viewportSize: 6,
          hint: "close",
        };
      },
    },
    actions: {
      activate: async (invocation) => {
        const item = menuItems(invocation.state.manager).find((candidate) => candidate.id === invocation.itemId);
        if (!item || item.disabled || !("action" in item) || !item.action) return { kind: "stay" };
        // Forward through the handlers below after their setup-ownership guards are installed.
        return menu.actions[item.action](invocation);
      },
      "review-attention": async ({ state }) => {
        const attention = state.manager.attention;
        if (attention && options.getAttention?.() !== attention) return { kind: "stay" };
        if (!attention) {
          const observation = state.manager.observation;
          if (!observation) return { kind: "stay" };
          // A head-only observation is not an authoritative decision. Load a fresh
          // snapshot only after the user activates the existing review flow.
          const { showRemoteSelectionReview } = await import("./remote-selection-ui.js");
          if (sessionSignal?.aborted) return { kind: "close" };
          const config = await loadConfig();
          if (sessionSignal?.aborted) return { kind: "close" };
          if (options.getObservation?.() !== observation || !observationMatchesConfig(observation, config)) {
            options.onObservationInvalidated?.();
            return { kind: "stay" };
          }
          // Keep the check-time hint on cancellation or failure. Route commits and
          // the manager's config/baseline reconciliation own invalidation.
          const result = await showRemoteSelectionReview(ctx, observation.setupName, sessionSignal, undefined, {
            origin: "sync",
            runRoute,
            onSelectionResolved: () => {
              if (!sessionSignal?.aborted && options.getObservation?.() === observation)
                options.onObservationInvalidated?.();
            },
          });
          if (sessionSignal?.aborted) return { kind: "close" };
          if (result.kind === "route-result") {
            return dispatchManagerResult(ctx, result.result, result.route, runRoute, sessionSignal);
          }
          return { kind: result.kind === "closed" || result.kind === "stale" ? "close" : "stay" };
        }
        const disposition = await showManagerAttention(ctx, attention, runRoute, sessionSignal, () =>
          options.onSelectionResolved?.(attention),
        );
        return { kind: disposition };
      },
      sync: async ({ state }) => {
        const pendingAttention = options.getAttention?.();
        if (pendingAttention?.decision.setupName === state.manager.configReview?.setupName) {
          ctx.ui.notify("Review synced content before starting Sync now.", "warning");
          return { kind: "stay" };
        }
        const result = await runCancellableOperation(ctx, "Checking current sync setup…", "sync", runRoute, {
          commitAware: true,
          signal: sessionSignal,
          target: state.manager.configReview?.setupName,
        });
        const disposition = await dispatchManagerResult(ctx, result, "sync", runRoute, sessionSignal);
        return disposition.kind === "close" ? { kind: "close" } : { kind: "stay" };
      },
      switch: async () => {
        const result = await showSetupSwitcher(ctx, runRoute, undefined, sessionSignal);
        return result === "pull-attempted" || result === "closed" ? { kind: "close" } : { kind: "stay" };
      },
      settings: async ({ state, signal: actionSignal }) => {
        const signal = sessionSignal ? AbortSignal.any([sessionSignal, actionSignal]) : actionSignal;
        const review = state.manager.configReview;
        const result = await showSyncSettings(ctx, runRoute, signal, review?.setupName);
        return { kind: result === "exit" ? "close" : "stay" };
      },
      pull: ({ state, signal }) => directionalAction("pull", state, signal),
      push: ({ state, signal }) => directionalAction("push", state, signal),
      setups: async () => {
        const result = await showSyncSetupManager(ctx, runRoute, sessionSignal);
        return result === "exit" ? { kind: "close" } : { kind: "stay" };
      },
      connections: async () => {
        await showStorageConnections(ctx, sessionSignal);
        return { kind: "stay" };
      },
      history: async ({ state }) => {
        const result = await runCancellableOperation(ctx, "Loading sync history…", "history", runRoute, {
          signal: sessionSignal,
          commitAware: true,
          cancelAcrossDialogs: true,
          target: state.manager.configReview?.setupName,
          cancelledMessage: "History review cancelled.",
        });
        return { kind: result.kind === "closed" ? "close" : "stay" };
      },
      diff: ({ state, signal }) => reviewDifferences(state.manager.configReview, signal),
      "daemon-recovery": async ({ signal }) => {
        await runRoute("daemon recover", signal);
        return { kind: "stay" };
      },
      recover: async ({ state, signal: actionSignal }) => {
        const result = await recoverSyncAccess(ctx, state.manager, runRoute, sessionSignal, actionSignal);
        return { kind: result === "close" ? "close" : "stay" };
      },
      refresh: async () => ({ kind: "stay" }),
      help: async () => {
        await runRoute("help");
        return { kind: "close" };
      },
      init: async () => {
        await runRoute("init", sessionSignal);
        return { kind: "stay" };
      },
      conflicts: async ({ state }) => {
        const result = await runCancellableOperation(ctx, "Reviewing private conflicts…", "conflicts", runRoute, {
          target: state.manager.configReview?.setupName,
          commitAware: true,
          signal: sessionSignal,
        });
        const disposition = await dispatchManagerResult(ctx, result, "sync", runRoute, sessionSignal);
        return disposition.kind === "close" ? { kind: "close" } : { kind: "stay" };
      },
    },
  });
  async function reviewDifferences(
    review: State["manager"]["configReview"],
    signal: AbortSignal,
  ): Promise<{ kind: "close" | "stay" }> {
    if (signal.aborted || !isCurrent()) return { kind: "close" };
    if (!review) return { kind: "stay" };
    const intent = ctx.mode === "tui" ? { intent: "read-diff" as const, fingerprint: review.fingerprint } : undefined;
    const result = await runRoute("diff", signal, undefined, review.setupName, undefined, undefined, intent);
    return { kind: signal.aborted || !isCurrent() || result?.kind === "closed" ? "close" : "stay" };
  }
  async function matchesManagerReview(fingerprint: string | undefined, signal: AbortSignal, settings = false) {
    try {
      const config = await (settings ? loadSettingsConfig() : loadConfig());
      validateOwner();
      signal.throwIfAborted();
      if (fingerprint === syncCheckConfigFingerprint(config)) return true;
    } catch {
      if (!isCurrent() || signal.aborted) return false;
    }
    ctx.ui.notify(
      "Sync setup changed while the manager was open. Review the refreshed setup before continuing.",
      "warning",
    );
    return false;
  }
  // Setup-specific actions must use the configuration shown by this screen, not
  // an active setup selected by another process while the menu was open.
  for (const action of [
    "review-attention",
    "sync",
    "settings",
    "pull",
    "push",
    "history",
    "diff",
    "conflicts",
  ] as const) {
    const activate = menu.actions[action];
    menu.actions[action] = async (invocation) => {
      validateOwner();
      const review = invocation.state.manager.configReview;
      const matches = await matchesManagerReview(review?.fingerprint, invocation.signal, action === "settings");
      if (invocation.signal.aborted || !isCurrent()) return { kind: "close" };
      return matches ? activate(invocation) : { kind: "stay" };
    };
  }
  const menuContext: ExtensionCommandContext = {
    ...ctx,
    ui: {
      ...ctx.ui,
      custom: (factory, customOptions) =>
        ctx.ui.custom((...args) => {
          const bound = (component: Component & { dispose?(): void }) => {
            const render = component.render.bind(component);
            // Kit menus use a one-cell layout floor; suppress it at a zero-column display boundary.
            component.render = (width) => (width <= 0 ? [] : render(width));
            return component;
          };
          const component = factory(...args);
          // Keep synchronous factories synchronous, including adapters that inspect their returned component.
          return component instanceof Promise ? component.then(bound) : bound(component);
        }, customOptions),
    },
  };
  const recovery: State["manager"] = {
    title:
      "Pi Sync recovery required\nDaemon cleanup could not be confirmed. Stop the daemon before retrying a transfer.",
    actions: ["Stop daemon for recovery…", "Help"],
  };
  const describe = async (signal: AbortSignal) => {
    if (options.needsDaemonRecovery?.()) return recovery;
    const pendingAttention = options.getAttention?.();
    const observation = options.getObservation?.();
    const manager = await describeManagerState(signal, pendingAttention, undefined, observation);
    if (signal.aborted || !isCurrent()) return manager;
    if (options.needsDaemonRecovery?.()) return recovery;
    // A busy operation suppresses baseline reads, not the stored check-time hint.
    if (
      observation &&
      options.getObservation?.() === observation &&
      !manager.observation &&
      !(manager.operation && operationBlocksChanges(manager.operation))
    ) {
      options.onObservationInvalidated?.();
    }
    if (pendingAttention && options.getAttention?.() === pendingAttention && !manager.attention) {
      options.onSelectionResolved?.(pendingAttention);
    }
    return manager;
  };
  await runMenu(menuContext, menu, {
    getState: async ({ signal }) => ({ manager: await describe(signal) }),
    signal: sessionSignal,
    isCurrent,
  });
}

async function showDirectionalConflict(
  ctx: ExtensionCommandContext,
  direction: "push" | "pull",
  setup: string,
  signal: AbortSignal,
  isCurrent: () => boolean,
  reviewDifferences: (signal: AbortSignal) => Promise<{ kind: "stay" | "back" | "close" }>,
): Promise<"force" | "back" | "close"> {
  const isPull = direction === "pull";
  let force = false;
  const menu = defineMenu<undefined, "conflict", "choose", ExtensionCommandContext>({
    start: "conflict",
    screens: {
      conflict: () => ({
        kind: "choice",
        title: `${isPull ? "Pull" : "Push"} stopped · ${safeTerminalText(setup)}`,
        lines: [
          isPull ? "Pull would discard local differences." : "Push would discard remote differences.",
          "No content was written.",
        ],
        items: [
          { id: "diff", label: "Review differences", description: "Compare files without transferring." },
          {
            id: "force",
            label: `Force ${direction}…`,
            description: `Review which ${isPull ? "local" : "remote"} files to replace or remove.`,
          },
          { id: "back", label: "Back" },
        ],
        action: "choose",
        initialItemId: "diff",
        hint: ctx.mode === "rpc" ? "close" : "back",
      }),
    },
    actions: {
      choose: ({ itemId, signal }) => {
        if (itemId === "diff") return reviewDifferences(signal);
        force = itemId === "force";
        return { kind: "back" };
      },
    },
  });
  const result = await runMenu(ctx, menu, { getState: () => undefined, signal, isCurrent });
  if (signal.aborted || !isCurrent() || result.kind !== "closed" || result.reason === "close") return "close";
  return force ? "force" : "back";
}

function syncMainMenuItem(
  label: string,
): ActionMenuItem<
  "main",
  | "sync"
  | "pull"
  | "push"
  | "diff"
  | "switch"
  | "settings"
  | "setups"
  | "connections"
  | "history"
  | "conflicts"
  | "recover"
  | "daemon-recovery"
  | "refresh"
  | "help"
  | "init"
> {
  const actions = {
    "Sync now": "sync",
    "Pull from remote": "pull",
    "Push to remote": "push",
    "View differences": "diff",
    "Switch sync setup": "switch",
    Settings: "settings",
    History: "history",
    "Review unresolved conflicts": "conflicts",
    "Restore sync access… (recommended)": "recover",
    "Stop daemon for recovery…": "daemon-recovery",
    "Refresh operation status": "refresh",
    "Sync setups…": "setups",
    "Storage connections…": "connections",
    Help: "help",
    "Set up sync": "init",
    "Use existing settings": "init",
  } as const;
  const action = actions[label as keyof typeof actions];
  if (!action) throw new Error(`Unknown sync manager action: ${label}`);
  return {
    id: action,
    label,
    action,
    description: {
      sync: "Merge changes on both sides.",
      pull: "Remote → this device; stops before overwriting local changes.",
      push: "This device → remote; stops before overwriting remote changes.",
      diff: "Inspect changes; no transfer.",
      settings: "Edit settings, setups, and storage connections.",
      history: "Review snapshots and recovery options.",
      switch: "Choose another sync setup.",
      conflicts: "Review unresolved file groups.",
      recover: "Review local lock recovery.",
      "daemon-recovery": "Review and stop the current daemon without starting another.",
      refresh: "Recheck the operation lock.",
      setups: "Manage sync setups.",
      connections: "Manage storage connections.",
      help: "Read sync commands and safety.",
      init: "Configure a sync setup.",
    }[action],
  };
}
