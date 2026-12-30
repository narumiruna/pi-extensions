import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  getOsc8LinkAtColumn,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { HorizontalRule, type HorizontalRuleOptions } from "./horizontal-rule.js";
import { sanitizeTerminalText } from "./terminal-text.js";

export interface EditorStatusWidgetState {
  collapsed: boolean;
}

export interface EditorStatusWidgetOptions {
  theme: Pick<Theme, "fg">;
  name?: string;
  summary?: string;
  state?: EditorStatusWidgetState;
  renderLabel?(width: number): string;
  renderCollapsedBody?(width: number): readonly string[];
  renderBody(width: number): readonly string[];
}

export class EditorStatusWidget implements Component {
  private readonly options: EditorStatusWidgetOptions;
  private readonly state: EditorStatusWidgetState;
  private readonly name: string;
  private readonly rule: HorizontalRule;
  private readonly ruleOptions: HorizontalRuleOptions;
  private layout: { width: number; lines: string[] } | undefined;
  private press: TuiMouseEvent | undefined;
  private invalidation = 0;
  private disposed = false;

  constructor(options: EditorStatusWidgetOptions) {
    this.options = options;
    this.state = options.state ?? { collapsed: false };
    this.name = sanitizeTerminalText(options.name ?? "").trim();
    this.ruleOptions = {
      labelAlignment: "left",
      ruleStyle: (text) => this.options.theme.fg("borderMuted", text),
      labelStyle: (text) => this.options.theme.fg("muted", text),
    };
    this.rule = new HorizontalRule(this.ruleOptions);
  }

  get collapsed(): boolean {
    return this.name !== "" && this.state.collapsed;
  }

  setCollapsed(collapsed: boolean): boolean {
    if (this.disposed || !this.name || this.state.collapsed === collapsed) return false;
    this.state.collapsed = collapsed;
    this.invalidate();
    return true;
  }

  invalidate() {
    this.invalidation++;
    this.layout = undefined;
    this.press = undefined;
    this.rule.invalidate();
  }

  render(width: number): string[] {
    if (this.disposed) return [];
    const previous = this.layout;
    const press = this.press;
    this.invalidate();
    const renderVersion = this.invalidation;
    const renderWidth = normalizeWidth(width);
    const collapsed = this.collapsed;
    const body = collapsed
      ? (this.options.renderCollapsedBody?.(renderWidth) ?? [])
      : this.options.renderBody(renderWidth);
    if (this.disposed) return [];
    const labelVersion = this.invalidation;
    this.ruleOptions.label = this.name ? this.label(renderWidth) : undefined;
    if (this.disposed || this.invalidation !== labelVersion) return [];
    const visibleBody = collapsed === this.collapsed ? body : [];
    const version = this.invalidation;
    const lines = [
      ...this.rule.render(renderWidth),
      ...visibleBody.map((line) => truncateToWidth(line, renderWidth, "")),
    ];
    if (this.disposed || this.invalidation !== version) return [];
    this.layout = { width: renderWidth, lines };
    if (
      press &&
      this.invalidation === renderVersion &&
      previous?.width === renderWidth &&
      previous.lines.length === lines.length &&
      previous.lines.every((line, index) => line === lines[index])
    )
      this.press = press;
    return lines;
  }

  private label(width: number) {
    const arrow = this.collapsed ? "▸" : "▾";
    if (this.options.renderLabel) {
      const labelWidth = Math.max(0, width - visibleWidth(`─ ${arrow}  `));
      const text = sanitizeTerminalText(this.options.renderLabel(labelWidth)).trim();
      return `${arrow} ${text || this.name}`;
    }
    const summary = sanitizeTerminalText(this.options.summary ?? "").trim();
    return `${arrow} ${this.name}${summary ? ` · ${summary}` : ""}`;
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    const layout = this.layout;
    const press = this.press;
    if (event.type !== "move") this.press = undefined;
    if (
      this.disposed ||
      !this.name ||
      !layout ||
      event.width !== layout.width ||
      !Number.isInteger(event.x) ||
      !Number.isInteger(event.y) ||
      event.x < 0 ||
      event.x >= layout.width ||
      event.y < 0 ||
      event.y >= Math.min(layout.lines.length, event.height) ||
      (event.button !== "left" && !(event.button === "none" && (event.type === "release" || event.type === "click"))) ||
      event.shift ||
      event.alt ||
      event.ctrl ||
      getOsc8LinkAtColumn(layout.lines[event.y] ?? "", event.x) !== undefined
    )
      return undefined;
    if (event.type === "press") {
      this.press = { ...event };
      return undefined;
    }
    if (
      !press ||
      press.x !== event.x ||
      press.y !== event.y ||
      press.screenX !== event.screenX ||
      press.screenY !== event.screenY ||
      press.width !== event.width ||
      press.height !== event.height
    )
      return undefined;
    if (event.type === "release") this.press = press;
    if (event.type !== "click") return undefined;
    return this.setCollapsed(!this.collapsed) ? { handled: true, render: true } : undefined;
  }

  dispose() {
    this.disposed = true;
    this.invalidate();
  }
}

function normalizeWidth(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}
