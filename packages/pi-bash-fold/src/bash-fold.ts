import {
  AssistantMessageComponent,
  BashExecutionComponent,
  type ExtensionAPI,
  keyText,
  type Theme,
  truncateTail,
  truncateToVisualLines,
} from "@earendil-works/pi-coding-agent";
import {
  type Component,
  Container,
  stripTerminalSequences,
  type TUI,
  type TuiMouseEvent,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";

const PREVIEW_LINES = 5;

interface BashDisplay {
  expanded: boolean;
  colorKey: "bashMode" | "dim";
  outputPad: number;
  outputLines: readonly string[];
  status: "running" | "complete" | "cancelled" | "error";
  exitCode?: number;
  truncationResult?: { truncated: boolean };
}

class BashRow implements Component {
  private cached?: {
    width: number;
    status: string;
    native?: readonly string[];
    lineCount: number;
    lastLineLength: number;
    lines: readonly string[];
  };

  constructor(
    readonly bash: BashExecutionComponent,
    private readonly theme: Theme,
  ) {}

  setExpanded(expanded: boolean) {
    this.bash.setExpanded(expanded);
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type !== "click" || event.button !== "left") return;
    const expanded = (this.bash as unknown as BashDisplay).expanded;
    const arrow = expanded ? "▾" : "▸";
    const lines = this.render(event.width);
    const row = expanded ? lines.findIndex((line) => line.includes(arrow)) : 1;
    if (row !== event.y || !lines[row]) return;
    const column = stripTerminalSequences(lines[row]).indexOf(arrow);
    if (column < 0 || column !== event.x) return;
    this.setExpanded(!expanded);
    return { handled: true };
  }

  setOutputPad(pad: number) {
    this.cached = undefined;
    this.bash.setOutputPad(pad);
  }

  invalidate() {
    this.cached = undefined;
    this.bash.invalidate();
  }

  render(width: number) {
    if (width <= 0) return [];
    const state = this.bash as unknown as BashDisplay;
    if (typeof state.expanded !== "boolean" || !state.status || !state.colorKey || !Array.isArray(state.outputLines)) {
      return this.bash.render(width);
    }
    const native = state.expanded ? this.bash.render(width) : undefined;
    const lineCount = state.outputLines.length;
    const lastLineLength = state.outputLines.at(-1)?.length ?? 0;
    const cached = this.cached;
    if (
      cached?.width === width &&
      cached.status === state.status &&
      cached.native === native &&
      cached.lineCount === lineCount &&
      cached.lastLineLength === lastLineLength
    ) {
      return cached.lines;
    }
    const lines = native ? this.renderExpanded(native, width, state) : this.renderCollapsed(width, state);
    this.cached = { width, status: state.status, native, lineCount, lastLineLength, lines };
    return lines;
  }

  private renderExpanded(native: readonly string[], width: number, state: BashDisplay) {
    const header = native.findIndex((line) => line.includes("$"));
    if (header < 0) return native;
    const title = native[header].trimEnd().replace("$", "▾ $");
    const lines = native.toSpliced(header, 1, ...wrapTextWithAnsi(title, width));
    const key = keyText("app.tools.expand");
    if (!key) return lines;

    const shortcut = this.theme.fg("dim", key);
    if (state.status !== "running" && lines.findLast((line) => line.includes(shortcut))) return lines;

    const hint = this.theme.fg("dim", `(${key} to collapse)`);
    const withHint = `${title}  ${hint}`;
    if (visibleWidth(withHint) <= width) {
      lines[header] = withHint;
    } else {
      const pad = " ".repeat(state.outputPad);
      const footer = visibleWidth(pad + hint) <= width ? pad + hint : shortcut;
      lines.splice(-1, 0, truncateToWidth(footer, width, "…"));
    }
    return lines;
  }

  private renderCollapsed(width: number, state: BashDisplay) {
    const { theme } = this;
    let status = "";
    if (state.status === "running") status = theme.fg("muted", " (running)");
    if (state.status === "cancelled") status = theme.fg("warning", " (cancelled)");
    if (state.status === "error") status = theme.fg("error", ` (exit ${state.exitCode})`);
    if (state.truncationResult?.truncated) status += theme.fg("warning", " (truncated)");

    const command = stripTerminalSequences(this.bash.getCommand()).replace(/\p{Cc}+/gu, " ");
    const pad = " ".repeat(state.outputPad);
    const title = pad + theme.fg(state.colorKey, theme.bold(`▸ $ ${command}`));
    const key = keyText("app.tools.expand");
    const hint = key ? theme.fg("dim", `  (${key} to expand)`) : "";
    const room = width - visibleWidth(status);
    const label = truncateToWidth(title, room, "…") + status;
    const summary = visibleWidth(title + hint) <= room ? label + hint : truncateToWidth(label, width, "…");
    const border = theme.fg(state.colorKey, "─".repeat(width));
    const { content, truncated } = truncateTail(this.bash.getOutput());
    const lines = content ? content.split("\n") : [];
    if (!truncated && !state.truncationResult?.truncated && lines.at(-1) === "") lines.pop();
    const tail = lines.slice(-PREVIEW_LINES);
    const { visualLines } = truncateToVisualLines(tail.join("\n"), PREVIEW_LINES, width, state.outputPad);
    const rows = visualLines.length ? visualLines : Array<string>(tail.length).fill("");
    const preview = rows.map((line) => theme.fg("muted", truncateToWidth(line, width, "")));
    return [border, summary, ...preview, border];
  }
}

function attach(tui: TUI, theme: Theme) {
  const [document, pending] = tui.children;
  if (!(document instanceof Container) || !(pending instanceof Container) || document.children.length !== 3) return;
  const chat = document.children[2];
  if (!(chat instanceof Container)) return;

  const addChat = chat.addChild;
  const clearChat = chat.clear;
  const addPending = pending.addChild;
  const moved = new Map<BashExecutionComponent, BashRow>();
  const fold = (child: Component) => (child instanceof BashExecutionComponent ? new BashRow(child, theme) : child);

  const appendChat = (child: Component) => {
    if (child instanceof BashExecutionComponent) {
      const row = moved.get(child);
      moved.delete(child);
      if (row && chat.children.includes(row)) return;
    }
    addChat.call(chat, fold(child));
  };

  const appendPending = (child: Component) => {
    if (!(child instanceof BashExecutionComponent)) return addPending.call(pending, child);
    const existing = moved.get(child);
    if (existing && chat.children.includes(existing)) return;
    const row = existing ?? new BashRow(child, theme);
    moved.set(child, row);
    const reply = chat.children.findLastIndex(
      (item) => item instanceof AssistantMessageComponent && Reflect.get(item, "isStreaming"),
    );
    if (reply < 0) addChat.call(chat, row);
    else chat.children.splice(reply, 0, row);
  };

  const clearForRebuild = () => {
    clearChat.call(chat);
    if (!moved.size) return;
    queueMicrotask(() => {
      for (const bash of moved.keys()) appendPending(bash);
      if (moved.size) tui.requestRender();
    });
  };

  chat.children = chat.children.map(fold);
  chat.addChild = appendChat;
  chat.clear = clearForRebuild;
  pending.addChild = appendPending;
  for (const child of [...pending.children]) {
    if (!(child instanceof BashExecutionComponent)) continue;
    pending.removeChild(child);
    appendPending(child);
  }

  return () => {
    if (chat.addChild === appendChat) chat.addChild = addChat;
    if (chat.clear === clearForRebuild) chat.clear = clearChat;
    if (pending.addChild === appendPending) pending.addChild = addPending;
    chat.children = chat.children.flatMap<Component>((child) => {
      if (!(child instanceof BashRow)) return [child];
      return moved.has(child.bash) ? [] : [child.bash];
    });
    for (const bash of moved.keys()) pending.addChild(bash);
    moved.clear();
  };
}

export default function bashFold(pi: ExtensionAPI) {
  let detach: (() => void) | undefined;
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.setWidget("pi-bash-fold", (tui, theme) => {
      detach = attach(tui, theme);
      return new Container();
    });
    ctx.ui.setWidget("pi-bash-fold", undefined);
    if (!detach) ctx.ui.notify("pi-bash-fold: unrecognized Pi layout. Using the default Bash display.", "warning");
  });
  pi.on("session_shutdown", () => {
    detach?.();
    detach = undefined;
  });
}
