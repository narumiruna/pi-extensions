import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { DEFAULT_SYNC_INCLUDE } from "../../engine/policy/include.js";
import { readLocalConfigObject } from "../../engine/settings/settings-store.js";
import type { SyncPolicySettings } from "../../engine/settings/settings-types.js";
import { validateConfigName } from "../../engine/settings/settings-validation.js";
import { captureMutationOwner } from "../../engine/sync/sync-local.js";
import { safeTerminalText } from "../../engine/text.js";
import { lifecycleSummary } from "../automatic-sync-summary.js";
import { LIFECYCLE_COMPATIBILITY } from "../sync-behavior.js";
import {
  acknowledgeSessions,
  directoryScopeLines,
  promptDirectoryRules,
  starterDirectoryRules,
} from "./directory-rules.js";
import { promptTextInput } from "./text-input.js";

export async function readSetupConnection(name: string, signal?: AbortSignal) {
  const connection = (await readLocalConfigObject())?.storageConnections[name];
  signal?.throwIfAborted();
  if (!connection) throw new Error("Storage connection changed; reopen setup.");
  return connection;
}

export async function chooseSetupPolicy(
  ctx: ExtensionCommandContext,
  signal?: AbortSignal,
  { legacySessions = false } = {},
): Promise<{ sync: SyncPolicySettings; lines: string[]; join: boolean } | undefined> {
  const validate = captureMutationOwner(ctx, signal);
  validate();
  const choice = await ctx.ui.select(
    "Choose synced content\n\nRecommended Pi settings uses Selected paths to sync a fixed list of Pi settings and resources.\nAgent directory includes eligible current and future files unless excluded.\nTo join existing storage, use the same scope as its published snapshot.",
    [
      "Recommended Pi settings",
      "Minimal settings",
      "Agent directory",
      "Agent directory · edit starter rules",
      "Join an existing remote",
      "Cancel",
    ],
    { signal },
  );
  if (signal?.aborted || !choice || choice === "Cancel") return undefined;
  validate();
  const join = choice === "Join an existing remote";
  if (
    !join &&
    choice !== "Agent directory" &&
    choice !== "Agent directory · edit starter rules" &&
    choice !== "Recommended Pi settings" &&
    choice !== "Minimal settings"
  )
    return undefined;
  const joinScope = join
    ? await ctx.ui.select(
        "Choose the existing remote's scope\n\nUse Selected paths for an older setup with an include list. These choices do not change the remote's scope.",
        ["Pi agent directory", "Selected paths", "Cancel"],
        { signal },
      )
    : undefined;
  if (signal?.aborted || (join && joinScope !== "Pi agent directory" && joinScope !== "Selected paths"))
    return undefined;
  validate();
  const legacy =
    choice === "Recommended Pi settings" || choice === "Minimal settings" || joinScope === "Selected paths";
  const draft = starterDirectoryRules();
  const editRules = choice === "Agent directory · edit starter rules";
  if (editRules) {
    const exclude = await promptDirectoryRules(ctx, "exclude", draft.exclude, signal);
    if (signal?.aborted || !exclude) return undefined;
    validate();
    draft.exclude = exclude;
    const reinclude = await promptDirectoryRules(ctx, "reinclude", draft.reinclude, signal);
    if (signal?.aborted || !reinclude) return undefined;
    validate();
    draft.reinclude = reinclude;
  }
  const actions = { onStartup: "off", onShutdown: "off" } as const;
  const sessions = join || (legacy && !legacySessions) ? false : await chooseSessions(ctx, signal);
  if (signal?.aborted || sessions === undefined) return undefined;
  validate();
  const remoteWarning = join
    ? "After saving, compare the remote policy. Sessions start Off. No policy is adopted without your review."
    : "If this location already has sync data, compare its policy in Settings before transferring. A mismatch blocks sync.";
  draft.sessions = sessions;
  if (sessions && !editRules) draft.exclude = draft.exclude.filter((rule) => rule !== "sessions");
  const include = choice === "Minimal settings" ? ["settings.json", "AGENTS.md"] : [...DEFAULT_SYNC_INCLUDE];
  const sync: SyncPolicySettings = legacy
    ? { include: [...include, ...(sessions ? ["sessions"] : [])], ...actions }
    : {
        scope: "agent-directory",
        exclude: draft.exclude,
        ...(draft.reinclude.length ? { reinclude: draft.reinclude } : {}),
        sessions,
        ...actions,
      };
  return {
    sync,
    lines: [
      ...lifecycleSummary(sync),
      LIFECYCLE_COMPATIBILITY,
      ...(legacy ? includedContentLines(include, sessions) : directoryScopeLines(draft)),
      remoteWarning,
    ],
    join,
  };
}

export async function finishSetup(
  ctx: ExtensionCommandContext,
  name: string,
  message: string,
  join: boolean,
  signal?: AbortSignal,
) {
  if (signal?.aborted) return;
  ctx.ui.notify(message, "info");
  if (!join) return;
  const { showRemoteSelectionReview } = await import("../remote-selection-ui.js");
  if (signal?.aborted) return;
  await showRemoteSelectionReview(ctx, name, signal, undefined, { origin: "settings" });
}

async function chooseSessions(ctx: ExtensionCommandContext, signal?: AbortSignal) {
  const choice = await ctx.ui.select(
    "Session conversations\n\nSessions can contain prompts, tool output, paths, screenshots, and secrets.",
    ["Keep sessions off (recommended)", "Include session conversations", "Cancel"],
    { signal },
  );
  signal?.throwIfAborted();
  if (!choice || choice === "Cancel") return undefined;
  if (choice !== "Include session conversations") return false;
  return (await acknowledgeSessions(ctx, signal)) ? true : undefined;
}

function includedContentLines(include: readonly string[], sessions = false) {
  const paths = [...include, ...(sessions && !include.includes("sessions") ? ["sessions"] : [])];
  return [
    `Included content: ${paths.length} paths`,
    ...paths.map((item) => `  ${safeTerminalText(item)}`),
    `Sessions: ${sessions ? "On — privacy warning acknowledged" : "Off"}`,
  ];
}

export async function promptResourceName(
  ctx: ExtensionCommandContext,
  kind: "sync setup" | "storage connection",
  defaultValue: string,
  signal?: AbortSignal,
  literalBrackets = false,
) {
  return promptTextInput(
    ctx,
    `Name this ${kind}\n\nA local label, such as home or work.`,
    {
      defaultValue,
      rejectPlaceholders: !literalBrackets,
      validate: async (name) => {
        validateConfigName(name, kind);
        const settings = await readLocalConfigObject();
        signal?.throwIfAborted();
        const names = kind === "sync setup" ? settings?.syncSetups : settings?.storageConnections;
        if (names && Object.hasOwn(names, name)) {
          throw new Error(`A ${kind} with this name already exists. Choose a different name.`);
        }
        return name;
      },
    },
    signal,
  );
}
