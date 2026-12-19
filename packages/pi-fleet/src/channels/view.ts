import type { ExtensionCommandContext, Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type Focusable,
  Input,
  Key,
  matchesKey,
  type TUI,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { HorizontalRule, renderBoundedFrame } from "@narumitw/pi-tui-kit";
import type { FleetController } from "../fleet-controller.js";
import { safeError, safeTerminalLine, safeTerminalText } from "../text.js";
import type { ChannelSession } from "./session.js";

export async function showChannels(ctx: ExtensionCommandContext, controller: FleetController, signal: AbortSignal) {
  if (ctx.mode !== "tui") throw new Error("The channel view requires the TUI. Use session_bus in RPC mode.");
  const session = controller.channels(ctx);
  await session.refresh(signal);
  if (signal.aborted || session.signal.aborted) return;
  await ctx.ui.custom<void>(
    (tui, theme, _keys, done) =>
      new ChannelView(
        tui,
        theme,
        session,
        async (targetSessionId, text, operation) => {
          const { acknowledgement } = await controller.send(ctx, { targetSessionId, text, mode: "notify" }, operation);
          if (!acknowledgement.accepted) throw new Error(acknowledgement.error ?? "Message rejected");
        },
        signal,
        done,
      ),
  );
}

interface Destination {
  id: string;
  name: string;
  group: string;
  members?: number;
}

export class ChannelView implements Component, Focusable {
  private input = new Input({ placeholder: "Message" });
  private transcript?: { target: string; width: number; lines: string[] };
  private readonly stop = new AbortController();
  private readonly signal: AbortSignal;
  private readonly unwatch: () => void;
  private readonly drafts = new Map<string, string>();
  private selected: string;
  private editing = false;
  private active = false;
  private busy = false;
  private status = "";
  private offset = 0;
  private page = 1;

  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly session: ChannelSession,
    private readonly dm: (id: string, text: string, signal: AbortSignal) => Promise<void>,
    signal: AbortSignal,
    private readonly done: () => void,
  ) {
    this.selected = session.repo ?? "general";
    this.signal = AbortSignal.any([signal, session.signal, this.stop.signal]);
    this.unwatch = session.watch(() => {
      this.transcript = undefined;
      tui.requestRender();
    });
    this.signal.addEventListener("abort", this.close, { once: true });
    if (this.signal.aborted) this.close();
  }

  get focused() {
    return this.active;
  }
  set focused(value: boolean) {
    this.active = value;
    this.input.focused = value && this.editing;
  }
  invalidate() {
    this.transcript = undefined;
    this.input.invalidate();
  }
  dispose() {
    this.signal.removeEventListener("abort", this.close);
    this.stop.abort();
    this.unwatch();
  }
  private readonly close = () => {
    this.dispose();
    this.done();
  };

  private destinations(): Destination[] {
    const channels = this.session.list().sort((a, b) => Number(b.joined) - Number(a.joined));
    return [
      ...channels.map((c) => ({ ...c, group: c.joined ? "Joined" : "Public · preview" })),
      ...this.session.peers.map((p) => ({
        id: `@${p.sessionId}`,
        name: `@${safeTerminalLine(p.name ?? p.sessionId)}`,
        group: "Direct messages",
      })),
    ];
  }

  render(width: number): string[] {
    if (width < 1) return [];
    const available = Math.floor(width);
    const fit = (s: string, w = available) => truncateToWidth(s, w, "…");
    const dim = (s: string) => this.theme.fg("dim", s);
    const highlight = (s: string) => this.theme.fg("accent", this.theme.bold(s));
    const targets = this.destinations();
    const current = targets.find((d) => d.id === this.selected);
    const left = available >= 62 ? Math.min(32, Math.floor(available / 3)) : 0;
    const right = available - (left ? left + 3 : 0);
    const maxRows = Math.max(1, Math.min(28, Math.floor(this.tui.terminal.rows) - 3));
    const rows = Math.max(1, maxRows - (this.editing ? 8 : 7));
    this.page = rows;
    this.session.markRead(this.selected);
    const unread = this.session.unreadCounts();
    const sidebar: string[] = [];
    let activeRow = 0;
    let previous = "";
    for (const item of targets) {
      if (item.group !== previous) sidebar.push(dim(item.group));
      previous = item.group;
      const active = item.id === this.selected;
      if (active) activeRow = sidebar.length;
      const count = unread.get(item.id);
      const label = `${active ? "›" : " "} ${item.name}${count ? ` [${count} new]` : ""}`;
      sidebar.push(active ? highlight(label) : label);
    }
    const first = Math.max(0, Math.min(sidebar.length - rows, activeRow - Math.floor(rows / 2)));
    if (!this.transcript || this.transcript.target !== this.selected || this.transcript.width !== right) {
      const lines: string[] = [];
      for (const entry of this.session.history(this.selected)) {
        const name = entry.from === this.session.self.sessionId ? "you" : safeTerminalLine(entry.name);
        const stamp = new Date(entry.issuedAt).toTimeString().slice(0, 5);
        lines.push(fit(`${highlight(name)} ${dim(stamp)}`, right));
        lines.push(...wrapTextWithAnsi(safeTerminalText(entry.text), right));
      }
      if (!lines.length) lines.push(dim("No recent messages."));
      this.transcript = { target: this.selected, width: right, lines };
    }
    const { lines } = this.transcript;
    this.offset = Math.min(this.offset, Math.max(0, lines.length - rows));
    const start = Math.max(0, lines.length - rows - this.offset);
    const members = this.session.peers
      .filter((p) => p.channels?.joined.includes(this.selected))
      .map((p) => safeTerminalLine(p.name ?? p.sessionId));
    if (this.session.accepts(this.selected)) members.unshift("you");
    const header =
      current?.members === undefined
        ? `${current?.name ?? "Unavailable"} · ${this.selected.slice(1)}`
        : `${current.name} · ${current.group} · ${current.members} members: ${members.join(", ")}`;
    const output: string[] = [];
    for (let i = 0; i < rows; i++) {
      const label = left ? fit(sidebar[first + i] ?? "", left) : "";
      const prefix = left ? label + " ".repeat(Math.max(0, left - visibleWidth(label))) + dim(" │ ") : "";
      output.push(prefix + fit(lines[start + i] ?? "", right));
    }
    const member = this.session.accepts(this.selected);
    const action = current?.members === undefined ? "Enter write" : member ? "Enter write · Space leave" : "Enter join";
    const hint = this.editing
      ? "Enter send · Esc back"
      : `↑↓ select · ${action} · R refresh · PgUp/PgDn scroll · Esc close`;
    const warning = this.session.partial ? "Partial peer list. " : "";
    if (this.editing && available >= 5) output.push(...this.input.render(available));
    const rule = new HorizontalRule({ ruleStyle: (text) => this.theme.fg("border", text) }).render(available)[0] ?? "";
    const focusedRow = this.editing ? output.length - 1 : left ? activeRow - first : 0;
    return renderBoundedFrame({
      width: available,
      maxRows,
      rule,
      title: [highlight(`Pi Fleet  ${header}`)],
      content: output,
      priorityRows: [focusedRow],
      focusedRow,
      hints: [this.theme.fg("warning", warning + this.status), dim(hint)],
      compactHint: dim(hint),
    });
  }

  handleInput(data: string): void {
    if (this.signal.aborted) return;
    if (matchesKey(data, Key.ctrl("c")) || (matchesKey(data, Key.escape) && !this.editing)) {
      this.close();
      return;
    }
    if (this.busy) return;
    this.status = "";
    if (matchesKey(data, Key.pageUp)) this.offset += this.page;
    else if (matchesKey(data, Key.pageDown)) this.offset = Math.max(0, this.offset - this.page);
    else if (this.editing) {
      if (matchesKey(data, Key.escape)) {
        this.drafts.set(this.selected, this.input.getValue());
        this.setEditing(false);
      } else if (matchesKey(data, Key.enter)) {
        const text = this.input.getValue().trim();
        if (text) void this.run(() => this.send(text));
      } else this.input.handleInput(data);
    } else if (matchesKey(data, Key.up) || matchesKey(data, Key.down)) {
      const items = this.destinations();
      const index = items.findIndex((d) => d.id === this.selected);
      this.selected = items[(index + (matchesKey(data, Key.up) ? -1 : 1) + items.length) % items.length].id;
      this.offset = 0;
    } else if (data === "r" || data === "R") {
      void this.run(async () => {
        await this.session.refresh(this.signal);
        this.transcript = undefined;
        if (!this.destinations().some((d) => d.id === this.selected)) this.selected = "general";
      });
    } else if (matchesKey(data, Key.enter) || data === " ") {
      const direct = this.selected.startsWith("@");
      const joined = this.session.accepts(this.selected);
      if (!direct && (!joined || data === " ")) {
        try {
          this.session.subscribe(this.selected, !joined);
          this.status = joined ? "Left channel" : "Joined channel";
        } catch (error) {
          this.status = safeError(error);
        }
      } else if (data !== " ") this.setEditing(true);
    }
    this.tui.requestRender();
  }

  private setEditing(value: boolean) {
    this.editing = value;
    this.input = new Input({ placeholder: "Message" });
    this.input.focused = this.active && value;
    this.input.setValue(value ? (this.drafts.get(this.selected) ?? "") : "");
  }

  private async send(text: string) {
    if (this.selected.startsWith("@")) {
      await this.dm(this.selected.slice(1), text, this.signal);
      this.status = "DM accepted";
    } else {
      await this.session.refresh(this.signal);
      const result = await this.session.post(this.selected, text, this.signal);
      this.status = `Posted · ${result.accepted} accepted · ${result.failed.length} unconfirmed`;
    }
    this.drafts.delete(this.selected);
    this.setEditing(false);
    this.offset = 0;
  }

  private async run(action: () => Promise<void>) {
    this.busy = true;
    this.status = "Working…";
    try {
      await action();
      if (this.status === "Working…") this.status = "";
    } catch (error) {
      this.status = safeError(error);
    } finally {
      this.busy = false;
      if (!this.signal.aborted) this.tui.requestRender();
    }
  }
}
