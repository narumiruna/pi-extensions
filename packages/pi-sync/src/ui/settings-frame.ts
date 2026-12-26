import { stripVTControlCharacters } from "node:util";
import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { createFramedSettingsMouseRouter } from "@narumitw/pi-tui-kit";

const MIN_SEARCH_ROWS = 6;

export function boundedSettingsUI(ctx: ExtensionCommandContext): ExtensionCommandContext["ui"] {
  return {
    ...ctx.ui,
    custom: (factory, options) =>
      ctx.ui.custom((tui, ...args) => {
        const terminal = new Proxy(tui.terminal, {
          get: (target, key) => (key === "rows" ? Math.max(MIN_SEARCH_ROWS, target.rows) : Reflect.get(target, key)),
        });
        const screenTui = new Proxy(tui, {
          get(target, key) {
            if (key === "terminal") return terminal;
            const value = Reflect.get(target, key);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        const guard = <T extends Component>(component: T) => guardSettingsFrame(component, tui.terminal);
        const component = factory(screenTui, ...args);
        return component instanceof Promise ? component.then(guard) : guard(component);
      }, options),
  };
}

function guardSettingsFrame<T extends Component>(component: T, terminal: TUI["terminal"]): T {
  const render = component.render.bind(component);
  const handleInput = component.handleInput?.bind(component);
  const dispatch = component.handleMouse?.bind(component);
  let viewport = { width: 0, rows: 0 };
  let pressed: typeof viewport | "cancelled" | undefined;
  const mouse = createFramedSettingsMouseRouter((event) => {
    if (pressed && (event.type === "wheel" || (event.type === "click" && event.button !== "left"))) {
      pressed = "cancelled";
    }
    return dispatch?.(event);
  });
  const resized = (width: number) => width !== viewport.width || terminal.rows !== viewport.rows;
  const reset = (width = 0) => {
    viewport = { width, rows: terminal.rows };
    mouse.clear();
  };
  if (handleInput) {
    component.handleInput = (data) => {
      reset();
      handleInput(data);
    };
  }
  component.render = (width) => {
    if (resized(width)) reset(width);
    if (width <= 0) return [];
    const lines = render(width);
    const compact = viewport.rows < MIN_SEARCH_ROWS;
    const start = compact ? compactSettingRow(lines) : 0;
    if (start < 0) {
      reset();
      return lines.slice(0, 1);
    }
    const visible = compact ? lines.slice(start, start + 1) : lines;
    mouse.setLayout({
      width,
      nativeHeight: lines.length,
      rows: visible.map((_, frameIndex) => ({ frameIndex, contentIndex: start + frameIndex })),
    });
    return visible;
  };
  component.handleMouse = (event) => {
    const leftPress = event.button === "left" && event.type === "press";
    if (leftPress) pressed = viewport;
    if (resized(event.width)) reset();
    if (event.button === "left" && event.type === "click") {
      const cancelled = pressed && pressed !== viewport;
      pressed = undefined;
      if (cancelled) return;
    }
    const result = mouse.handleMouse(event);
    if (leftPress && !result?.handled && !result?.focus && !result?.capture) pressed = "cancelled";
    return result;
  };
  return component;
}

function compactSettingRow(lines: readonly string[]) {
  const plain = lines.map((line) => stripVTControlCharacters(line));
  const active = plain.findIndex((line) => line.startsWith("→"));
  return active >= 0 ? active : plain.findIndex((line) => line.startsWith(">"));
}
