import { addAbortListener } from "node:events";
import {
  copyToClipboard,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { createLinkMarker } from "./external-link-marker.js";
import { requestViewer } from "./file-action-menu.js";
import { createHoverPreview } from "./hover-preview.js";
import { renderInlineMarkup } from "./inline-markup.js";
import {
  type InlineSettings,
  loadInlineSettings,
  saveCodeBlockCopyButtonPosition,
  saveCodeBlockCopyMode,
} from "./settings.js";
import { createTranscriptCopy } from "./transcript-copy.js";
import { createTranscriptSelection } from "./transcript-selection.js";
import { createWikilinks } from "./wikilinks.js";

const WIDGET_KEY = "pi-inline-markup.preview";

type SettingsMenu = typeof import("./settings-menu.js");

async function waitForMenu(load: () => Promise<SettingsMenu>, signal: AbortSignal): Promise<SettingsMenu | undefined> {
  const aborted = Promise.withResolvers<undefined>();
  const listener = addAbortListener(signal, () => aborted.resolve(undefined));
  try {
    return await Promise.race([load(), aborted.promise]);
  } finally {
    listener[Symbol.dispose]();
  }
}

interface Session {
  cwd: string;
  theme: Theme;
  tui: TUI;
  owner: ExtensionContext["sessionManager"];
  marker: ReturnType<typeof createLinkMarker>;
  copy: ReturnType<typeof createTranscriptCopy>;
  selection: ReturnType<typeof createTranscriptSelection>;
  settings?: InlineSettings;
  clearWidget(): void;
  dismissPreview(): void;
  wiki?: ReturnType<typeof createWikilinks>;
  menu?: AbortController;
}

function setWikilinks(session: Session, enabled: boolean): void {
  if (enabled === Boolean(session.wiki)) return;
  session.dismissPreview();
  if (enabled) {
    session.wiki = createWikilinks(session.cwd, () => {
      session.tui.invalidate();
      session.tui.requestRender();
    });
  } else {
    session.wiki?.dispose();
    session.wiki = undefined;
  }
  session.tui.invalidate();
  session.tui.requestRender();
}

export function inlineMarkupExtension(
  pi: ExtensionAPI,
  loadSettingsMenu: () => Promise<SettingsMenu> = () => import("./settings-menu.js"),
): void {
  let session: Session | undefined;
  const writes = new Set<Promise<boolean>>();

  pi.on("session_start", async (_event, { mode, cwd, ui, hasUI, sessionManager }) => {
    session?.clearWidget();
    if (mode !== "tui") return;
    const settings = new AbortController();
    const marker = createLinkMarker();
    const indent = pi.getSettings?.().markdown?.codeBlockIndent;
    let dispose: (() => void) | undefined;
    try {
      ui.setWidget(
        WIDGET_KEY,
        (tui, theme) => {
          const copy = createTranscriptCopy(
            tui,
            theme,
            indent,
            copyToClipboard,
            (success, kind) => {
              if (!hasUI || session !== current) return;
              const [copied, failed] =
                kind === "code"
                  ? ["Code copied", "Could not copy the code block."]
                  : ["File path copied", "Could not copy the file path."];
              ui.notify(success ? copied : failed, success ? "info" : "error");
            },
            pi.events ? (href) => requestViewer(pi.events, sessionManager, href) : undefined,
          );
          const selection = createTranscriptSelection(tui, theme, indent);
          const preview = createHoverPreview(tui, theme, cwd, (href) => current.wiki?.findPreview(href), marker, copy);
          const current: Session = {
            cwd,
            theme,
            tui,
            owner: sessionManager,
            marker,
            copy,
            selection,
            clearWidget: () => ui.setWidget(WIDGET_KEY, undefined),
            dismissPreview: preview.dismiss,
          };
          session = current;
          dispose = () => {
            if (settings.signal.aborted) return;
            if (session === current) session = undefined;
            settings.abort();
            current.menu?.abort();
            marker.clear();
            copy.dispose();
            selection?.dispose();
            preview.dispose();
            current.wiki?.dispose();
            current.wiki = undefined;
          };
          // Restored messages may have rendered before Pi started the extension.
          tui.invalidate();
          return { ...preview, dispose };
        },
        { placement: "belowEditor" },
      );
      const snapshot = await loadInlineSettings(settings.signal);
      if (settings.signal.aborted || session?.marker !== marker) return;
      session.settings = snapshot;
      session.copy.setButtonPosition(snapshot.codeBlockCopyButtonPosition);
      session.copy.setMode(snapshot.codeBlockCopyMode);
      if (snapshot.saveBlocked && hasUI)
        ui.notify("pi-inline: Invalid or unreadable settings were ignored.", "warning");
    } catch (error) {
      if (session?.marker === marker) {
        const { clearWidget } = session;
        dispose?.();
        clearWidget();
      }
      throw error;
    }
  });

  pi.on("session_tree", (_event, ctx) => {
    if (session && session.owner === ctx.sessionManager) session.copy.dismissMenu();
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    if (session && session.owner === ctx.sessionManager) session.clearWidget();
    // The host may already have disposed the widget. Wait for writes that reached publication.
    await Promise.allSettled(writes);
  });

  async function handler(args: string, ctx: ExtensionCommandContext): Promise<void> {
    if (args.trim()) throw new Error("Usage: /inline (no arguments)");
    if (ctx.mode !== "tui" || !ctx.hasUI) throw new Error("/inline is available only in the terminal UI.");
    const current = session;
    const active = current?.settings;
    if (!current || !active || current.owner !== ctx.sessionManager || current.menu) return;
    const menu = new AbortController();
    current.menu = menu;
    const live = () => session === current && current.menu === menu && !menu.signal.aborted;
    async function applyCopySetting(signal: AbortSignal, save: () => Promise<boolean>, apply: () => void) {
      if (!live() || signal.aborted) return false;
      const pending = save();
      writes.add(pending);
      try {
        const committed = await pending;
        if (session !== current || (!committed && signal.aborted)) return false;
        apply();
        return true;
      } finally {
        writes.delete(pending);
      }
    }
    try {
      let loaded: SettingsMenu | undefined;
      try {
        loaded = await waitForMenu(loadSettingsMenu, menu.signal);
      } catch {
        if (live()) throw new Error("Could not load Inline settings. Try /inline again or restart Pi.");
        return;
      }
      if (!loaded || !live()) return;
      const saved = await loadInlineSettings(menu.signal);
      if (!live()) return;
      await loaded.showInlineSettings(ctx, {
        signal: menu.signal,
        wikilinks: Boolean(current.wiki),
        setWikilinks: (enabled) => {
          if (live()) setWikilinks(current, enabled);
        },
        saveBlocked: Boolean(saved.saveBlocked),
        codeBlockCopyMode: active.codeBlockCopyMode,
        codeBlockCopyButtonPosition: active.codeBlockCopyButtonPosition,
        saveCodeBlockCopyMode: (mode, signal) =>
          applyCopySetting(
            signal,
            () => saveCodeBlockCopyMode(saved.codeBlockCopyMode, mode, signal),
            () => {
              saved.codeBlockCopyMode = mode;
              active.codeBlockCopyMode = mode;
              current.copy.setMode(mode);
            },
          ),
        saveCodeBlockCopyButtonPosition: (position, signal) =>
          applyCopySetting(
            signal,
            () => saveCodeBlockCopyButtonPosition(saved.codeBlockCopyButtonPosition, position, signal),
            () => {
              saved.codeBlockCopyButtonPosition = position;
              active.codeBlockCopyButtonPosition = position;
              current.copy.setButtonPosition(position);
            },
          ),
      });
    } finally {
      if (current.menu === menu) current.menu = undefined;
      menu.abort();
    }
  }

  pi.registerCommand("inline", { description: "Configure inline markup and code block copying", handler });

  // Pi 1.5.0 does not accept messageTypes registration options.
  pi.registerMarkdownTransformer((markdown, context) => {
    const { messageType } = context;
    if (!session || (messageType !== "user" && messageType !== "assistant")) return markdown;
    const { cwd, theme, wiki, marker, copy, selection } = session;
    const decorated = renderInlineMarkup(markdown, cwd, theme, messageType === "user", wiki, marker, (href, icon) =>
      copy.renderPathButton(href, icon, context),
    );
    const copyable = copy.transform(decorated, context);
    return selection?.transform(copyable, context) ?? copyable;
  });
}
