import { join } from "node:path";
import {
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionContext,
  getAgentDir,
} from "@earendil-works/pi-coding-agent";
import type { AutocompleteItem } from "@earendil-works/pi-tui";
import { EditorStatusWidget, type EditorStatusWidgetState } from "@narumitw/pi-tui-kit/editor-status-widget";
import { sanitizeTerminalText } from "@narumitw/pi-tui-kit/terminal-text";
import { POLL_INTERVAL_MS, REQUEST_TIMEOUT_MS } from "./quote-cache.js";
import { SharedQuotes } from "./quote-ipc.js";
import { fetchQuotes, QuoteRequestTimeoutError, type QuoteSource } from "./quotes.js";
import {
  formatTickerPlain,
  mergeQuoteResults,
  renderTickerBody,
  type TickerItem,
  type TickerView,
  tickerSummary,
} from "./render.js";
import { createSettingsWriter, loadSettings, normalizeSymbols, parseSymbols } from "./settings.js";

export interface StockTickerDependencies {
  createQuoteSource: (agentDir: string) => QuoteSource;
  createSettingsWriter: typeof createSettingsWriter;
  loadSettings: typeof loadSettings;
}

export const WIDGET_KEY = "ticker";
export const SETTINGS_FILE_NAME = "pi-ticker.json";
export { POLL_INTERVAL_MS, REQUEST_TIMEOUT_MS };

const HELP = "Usage: /ticker [SYMBOL ...] | /ticker refresh | /ticker reset | /ticker help";
const COMPLETIONS: AutocompleteItem[] = [
  { value: "refresh", label: "refresh", description: "Refresh quotes now" },
  { value: "reset", label: "reset", description: "Explain why no default reset is available" },
  { value: "help", label: "help", description: "Show command usage" },
];

export default function stockTicker(pi: ExtensionAPI, dependencies: Partial<StockTickerDependencies> = {}): void {
  let activeSession: ExtensionContext["sessionManager"] | undefined;
  let generation = 0;
  let cycleVersion = 0;
  let pollTimer: ReturnType<typeof setTimeout> | undefined;
  let requestController: AbortController | undefined;
  const nextPoll = new Map<string, number>();
  let source: QuoteSource | undefined;
  let closing = Promise.resolve();
  const createSource = dependencies.createQuoteSource ?? ((dir: string) => new SharedQuotes(dir));
  let sessionController: AbortController | undefined;
  const activeMenus = new Set<Promise<void>>();
  let symbols: string[] = [];
  let widgetEnabled = true;
  let widgetState: EditorStatusWidgetState = { collapsed: false };
  let view: TickerView = createInitialView(symbols);
  const settingsWriter = (dependencies.createSettingsWriter ?? createSettingsWriter)();
  const readSettings = dependencies.loadSettings ?? loadSettings;

  const ownsSession = (ctx: ExtensionContext, expectedGeneration = generation): boolean =>
    ctx.sessionManager === activeSession && expectedGeneration === generation;

  const publish = (ctx: ExtensionContext): void => {
    if (!ctx.hasUI || !ownsSession(ctx)) return;
    if (!widgetEnabled || view.items.length === 0) {
      ctx.ui.setWidget(WIDGET_KEY, undefined);
      return;
    }
    const snapshot = cloneView(view);
    if (ctx.mode === "tui") {
      const state = widgetState;
      ctx.ui.setWidget(
        WIDGET_KEY,
        (_tui, theme) =>
          new EditorStatusWidget({
            theme,
            name: "Ticker",
            summary: tickerSummary(snapshot),
            state,
            renderBody: (width) => renderTickerBody(snapshot, theme, width),
          }),
        { placement: "aboveEditor" },
      );
      return;
    }
    ctx.ui.setWidget(WIDGET_KEY, formatTickerPlain(snapshot), { placement: "aboveEditor" });
  };

  const stopPolling = (): void => {
    cycleVersion += 1;
    if (pollTimer) clearTimeout(pollTimer);
    pollTimer = undefined;
    nextPoll.clear();
    requestController?.abort();
    requestController = undefined;
    if (source) {
      closing = Promise.resolve(source.close());
      source = undefined;
    }
  };

  const clearWidget = (ctx: ExtensionContext): void => {
    if (ctx.hasUI) ctx.ui.setWidget(WIDGET_KEY, undefined);
  };

  const runCycle = async (
    ctx: ExtensionContext,
    expectedGeneration: number,
    expectedCycle: number,
    force: boolean,
  ): Promise<number | undefined> => {
    if (!ownsSession(ctx, expectedGeneration) || expectedCycle !== cycleVersion) return;
    view = { ...view, loading: true };
    publish(ctx);

    const controller = new AbortController();
    requestController = controller;
    const timeout = setTimeout(() => {
      controller.abort(new QuoteRequestTimeoutError());
    }, REQUEST_TIMEOUT_MS);
    timeout.unref();
    try {
      source ??= createSource(getAgentDir());
      const started = Date.now();
      const due = symbols.filter((symbol) => {
        const delay = (nextPoll.get(symbol) ?? started) - started;
        return delay <= 0 || delay > POLL_INTERVAL_MS;
      });
      const results = await fetchQuotes(due, controller.signal, source, force);
      if (!ownsSession(ctx, expectedGeneration) || expectedCycle !== cycleVersion) return;
      const finished = Date.now();
      let updatedAt = view.updatedAt;
      for (const { symbol, fetchedAt } of results) {
        const base = fetchedAt !== undefined && fetchedAt < started ? fetchedAt : finished;
        nextPoll.set(symbol, base + POLL_INTERVAL_MS);
        if (fetchedAt !== undefined) updatedAt = Math.max(updatedAt ?? fetchedAt, fetchedAt);
      }
      view = {
        items: mergeQuoteResults(view.items, results),
        loading: false,
        updatedAt,
      };
      publish(ctx);
      return Math.max(0, Math.min(...nextPoll.values()) - finished);
    } catch {
      if (!controller.signal.aborted && ownsSession(ctx, expectedGeneration) && expectedCycle === cycleVersion) {
        view = {
          items: view.items.map((item) => ({
            ...item,
            stale: Boolean(item.quote),
            error: "unavailable",
          })),
          loading: false,
          updatedAt: view.updatedAt,
        };
        publish(ctx);
      }
    } finally {
      clearTimeout(timeout);
      if (requestController === controller) requestController = undefined;
    }
  };

  const startCycle = (
    ctx: ExtensionContext,
    expectedGeneration = generation,
    reason: "start" | "poll" | "refresh" = "start",
  ): void => {
    if (!ownsSession(ctx, expectedGeneration)) return;
    if (!widgetEnabled || symbols.length === 0) {
      stopPolling();
      publish(ctx);
      return;
    }
    if (pollTimer) clearTimeout(pollTimer);
    requestController?.abort();
    if (reason !== "poll") nextPoll.clear();
    const expectedCycle = ++cycleVersion;
    void runCycle(ctx, expectedGeneration, expectedCycle, reason === "refresh").then((delay) => {
      if (!ownsSession(ctx, expectedGeneration) || expectedCycle !== cycleVersion) return;
      pollTimer = setTimeout(() => startCycle(ctx, expectedGeneration, "poll"), delay ?? POLL_INTERVAL_MS);
      pollTimer.unref();
    });
  };

  const openMenu = async (ctx: ExtensionCommandContext): Promise<void> => {
    const controller = sessionController;
    const expectedGeneration = generation;
    if (!controller || controller.signal.aborted || !ownsSession(ctx, expectedGeneration)) return;
    const running = (async () => {
      const { showTickerMenu } = await import("./menu.js");
      if (controller.signal.aborted || !ownsSession(ctx, expectedGeneration)) return;
      await showTickerMenu(ctx, {
        signal: controller.signal,
        isCurrent: () => !controller.signal.aborted && ownsSession(ctx, expectedGeneration),
        getSymbols: () => [...symbols],
        applySymbols: async (nextSymbols, signal) => {
          if (signal.aborted || !ownsSession(ctx, expectedGeneration)) return;
          const normalized = normalizeSymbols(nextSymbols, true);
          await settingsWriter.save(settingsPath(), normalized);
          if (signal.aborted || !ownsSession(ctx, expectedGeneration)) return;
          symbols = normalized;
          view = createInitialView(symbols);
          publish(ctx);
          startCycle(ctx, expectedGeneration);
        },
        getWidgetEnabled: () => widgetEnabled,
        applyWidgetEnabled: async (nextWidgetEnabled, signal) => {
          if (signal.aborted || !ownsSession(ctx, expectedGeneration)) return;
          await settingsWriter.saveWidgetEnabled(settingsPath(), nextWidgetEnabled);
          if (signal.aborted || !ownsSession(ctx, expectedGeneration)) return;
          widgetEnabled = nextWidgetEnabled;
          if (widgetEnabled) widgetState.collapsed = false;
          if (!widgetEnabled) stopPolling();
          publish(ctx);
          if (widgetEnabled) startCycle(ctx, expectedGeneration);
        },
        refresh: () => {
          if (!ownsSession(ctx, expectedGeneration)) return;
          if (!widgetEnabled) {
            notify(ctx, "Ticker widget is disabled. Enable it before refreshing.", "warning");
            return;
          }
          widgetState.collapsed = false;
          startCycle(ctx, expectedGeneration, "refresh");
        },
      });
    })();
    activeMenus.add(running);
    try {
      await running;
    } finally {
      activeMenus.delete(running);
    }
  };

  pi.on("session_start", async (_event, ctx) => {
    sessionController?.abort();
    stopPolling();
    activeSession = ctx.sessionManager;
    sessionController = new AbortController();
    const expectedGeneration = ++generation;
    symbols = [];
    widgetEnabled = true;
    widgetState = { collapsed: false };
    view = createInitialView(symbols);
    publish(ctx);

    await Promise.all([closing, settingsWriter.flush()]);
    if (!ownsSession(ctx, expectedGeneration)) return;
    const loaded = await readSettings(settingsPath());
    if (!ownsSession(ctx, expectedGeneration)) return;
    symbols = loaded.settings.symbols;
    widgetEnabled = loaded.settings.widgetEnabled;
    view = createInitialView(symbols);
    publish(ctx);
    if (loaded.warning) notify(ctx, loaded.warning, "warning");
    if (ctx.hasUI && widgetEnabled && symbols.length > 0) startCycle(ctx, expectedGeneration);
  });

  pi.on("session_shutdown", async (_event, ctx) => {
    if (!ownsSession(ctx)) return;
    sessionController?.abort();
    stopPolling();
    clearWidget(ctx);
    widgetState = { collapsed: false };
    activeSession = undefined;
    sessionController = undefined;
    generation += 1;
    await Promise.allSettled([closing, ...activeMenus]);
    await settingsWriter.flush();
  });

  pi.registerCommand("ticker", {
    description: "Show or change the stock ticker symbols",
    getArgumentCompletions: completeArguments,
    handler: async (argumentsText, ctx) => {
      if (!ctx.hasUI) {
        throw new Error("The /ticker command requires TUI or RPC mode.");
      }
      const input = argumentsText.trim();
      if (!input) {
        await openMenu(ctx);
        return;
      }

      const words = input.split(/\s+/);
      const route = words[0]?.toLowerCase();
      if (["help", "refresh", "reset"].includes(route ?? "") && words.length > 1) {
        notify(ctx, `${route} does not accept trailing arguments.`, "error");
        return;
      }
      if (route === "help") {
        notify(ctx, HELP);
        return;
      }
      if (route === "refresh") {
        if (!widgetEnabled) {
          notify(ctx, "Ticker widget is disabled. Enable it with /ticker before refreshing.", "warning");
          return;
        }
        if (ownsSession(ctx)) {
          widgetState.collapsed = false;
          startCycle(ctx, generation, "refresh");
        }
        notify(ctx, "Refreshing stock quotes.");
        return;
      }

      if (route === "reset") {
        notify(ctx, "No default ticker list is configured. Use /ticker SYMBOL ... instead.", "error");
        return;
      }

      let nextSymbols: string[];
      try {
        nextSymbols = parseSymbols([input]);
      } catch (error) {
        notify(ctx, errorMessage(error), "error");
        return;
      }
      try {
        await settingsWriter.save(settingsPath(), nextSymbols);
      } catch (error) {
        notify(ctx, `Could not save stock ticker settings: ${errorMessage(error)}`, "error");
        return;
      }
      if (!ownsSession(ctx)) return;
      symbols = nextSymbols;
      view = createInitialView(symbols);
      publish(ctx);
      startCycle(ctx);
      notify(ctx, `Stock ticker symbols: ${symbols.join(" ")}`);
    },
  });
}

export function settingsPath(): string {
  return join(getAgentDir(), SETTINGS_FILE_NAME);
}

export function completeArguments(prefix: string): AutocompleteItem[] | null {
  if (/\s/.test(prefix)) return null;
  const normalized = prefix.toLowerCase();
  const matches = COMPLETIONS.filter((item) => item.value.toLowerCase().startsWith(normalized));
  return matches.length > 0 ? matches : null;
}

function createInitialView(symbols: readonly string[]): TickerView {
  return {
    items: symbols.map((symbol): TickerItem => ({ symbol })),
    loading: true,
  };
}

function cloneView(view: TickerView): TickerView {
  return {
    ...view,
    items: view.items.map((item) => ({ ...item, quote: item.quote && { ...item.quote } })),
  };
}

function notify(ctx: ExtensionContext, message: string, type: "info" | "warning" | "error" = "info"): void {
  if (ctx.hasUI) ctx.ui.notify(sanitizeTerminalText(message), type);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
