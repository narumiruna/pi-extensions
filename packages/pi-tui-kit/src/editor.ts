import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { EditorDialog, type EditorOutcome } from "./components/editor-dialog.js";
import { runCustomInteraction } from "./custom-interaction.js";
import { sanitizeTerminalText } from "./terminal-text.js";

export interface EditorHandoff {
  retired?: boolean;
  pending?: Promise<void>;
}

export interface RunEditorOptions {
  title: string;
  prefill?: string;
  externalEditorCommand?: string;
  handoff?: EditorHandoff;
  signal?: AbortSignal;
  isCurrent?(): boolean;
}

export type RunEditorResult =
  | EditorOutcome
  | { kind: "stale" }
  | { kind: "unsupported"; mode: ExtensionContext["mode"] }
  | { kind: "error"; error: unknown };

export async function runEditor(ctx: ExtensionContext, options: RunEditorOptions): Promise<RunEditorResult> {
  const title = sanitizeTerminalText(options.title);
  let parent: ExtensionContext["ui"] | undefined;
  const canRestoreParent = () => {
    if (options.handoff?.retired) return false;
    try {
      return !parent || (ctx.hasUI && ctx.ui === parent);
    } catch {
      return false;
    }
  };
  const isCurrent = () => canRestoreParent() && options.isCurrent?.() !== false;
  const result = await runCustomInteraction<EditorOutcome, ExtensionContext>(ctx, {
    signal: options.signal,
    isCurrent,
    blocked: { kind: "question", message: title },
    create: (host) => {
      parent = ctx.ui;
      return new EditorDialog(host, { ...options, title, isCurrent }, canRestoreParent);
    },
    onError: () => {
      try {
        ctx.ui.notify("The editor could not complete the edit.", "error");
      } catch {}
    },
  });
  return result.kind === "completed" ? result.value : result;
}
