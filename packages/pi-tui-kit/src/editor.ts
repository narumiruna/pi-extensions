import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { EditorDialog, type EditorOutcome } from "./components/editor-dialog.js";
import { runCustomInteraction } from "./custom-interaction.js";
import { sanitizeTerminalText } from "./terminal-text.js";

export interface RunEditorOptions {
  title: string;
  prefill?: string;
  externalEditorCommand?: string;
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
  const result = await runCustomInteraction<EditorOutcome, ExtensionContext>(ctx, {
    signal: options.signal,
    isCurrent: options.isCurrent,
    blocked: { kind: "question", message: title },
    create: (host) => new EditorDialog(host, { ...options, title }),
    onError: () => {
      try {
        ctx.ui.notify("The editor could not complete the edit.", "error");
      } catch {}
    },
  });
  return result.kind === "completed" ? result.value : result;
}
