import type { ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import type { OverlayBounds, OverlayHandle, TUI, TuiAltScreen } from "@earendil-works/pi-tui";

interface Point {
  row: number;
  col: number;
}

interface Range {
  start: Point;
  end: Point;
}

interface SelectionHost extends Pick<TuiAltScreen, "resetTextSelection" | "requestRender"> {
  handleSelectionMouseEvent(event: { button: number; release: boolean; x: number; y: number }): void;
  getSelectionBounds(): Range | undefined;
  getSelectionColumns(
    line: string,
    row: number,
    range: Range,
    min?: number,
    max?: number,
  ): { start: number; end: number };
}

function clipSelection(tui: TUI, handle: OverlayHandle) {
  if (tui.mode !== "fullscreen" || typeof handle.getBounds !== "function") return;
  const host = tui.valueOf() as SelectionHost;
  const methods = ["handleSelectionMouseEvent", "getSelectionBounds", "getSelectionColumns"] as const;
  if (typeof host.resetTextSelection !== "function" || methods.some((key) => typeof host[key] !== "function")) return;
  const original = {
    mouse: host.handleSelectionMouseEvent.bind(host),
    bounds: host.getSelectionBounds.bind(host),
    columns: host.getSelectionColumns.bind(host),
  };
  let selection: OverlayBounds | undefined;
  const overrides: Pick<SelectionHost, (typeof methods)[number]> = {
    handleSelectionMouseEvent(event) {
      const press = !event.release && (event.button & 3) === 0 && (event.button & 32) === 0;
      if (press) selection = undefined;
      original.mouse(event);
      if (!press || !handle.isFocused()) return;
      const bounds = handle.getBounds();
      if (!bounds) return;
      const { col, row, width, height } = bounds;
      if (event.x > col && event.x < col + width - 1 && event.y > row && event.y < row + height - 1) {
        selection = bounds;
      }
    },
    getSelectionBounds() {
      const range = original.bounds();
      if (!range || !selection) return range;
      const { col, row, width, height } = selection;
      const current = handle.getBounds();
      if (
        !current ||
        current.col !== col ||
        current.row !== row ||
        current.width !== width ||
        current.height !== height
      ) {
        selection = undefined;
        host.resetTextSelection();
        return;
      }
      const top = row + 1;
      const bottom = row + height - 2;
      return {
        start: range.start.row < top ? { row: top, col: col + 1 } : range.start,
        end: range.end.row > bottom ? { row: bottom, col: col + width - 2 } : range.end,
      };
    },
    getSelectionColumns(line, row, range, min, max) {
      if (!selection) return original.columns(line, row, range, min, max);
      const left = Math.max(min ?? 0, selection.col + 1);
      const right = Math.min(max ?? Infinity, selection.col + selection.width - 1);
      return original.columns(line, row, range, left, right);
    },
  };
  const previous = methods.map((key) => [key, Object.getOwnPropertyDescriptor(host, key)] as const);
  function restore() {
    if (selection) {
      host.resetTextSelection();
      host.requestRender();
    }
    selection = undefined;
    for (const [key, descriptor] of previous) {
      if (host[key] !== overrides[key]) continue;
      if (descriptor) Object.defineProperty(host, key, descriptor);
      else Reflect.deleteProperty(host, key);
    }
  }
  try {
    for (const key of methods) {
      Object.defineProperty(host, key, { value: overrides[key], configurable: true, writable: true });
    }
    return restore;
  } catch {
    restore();
  }
}

export function fileReviewUI(ui: ExtensionUIContext, onReady?: () => void) {
  let restore: (() => void) | undefined;
  const custom: ExtensionUIContext["custom"] = (factory, options) => {
    if (!options?.overlay) return ui.custom(factory, options);
    let renderer: TUI | undefined;
    return ui.custom(
      (tui, ...args) => {
        renderer = tui;
        return factory(tui, ...args);
      },
      {
        ...options,
        onHandle(handle) {
          options.onHandle?.(handle);
          if (renderer) restore = clipSelection(renderer, handle);
          const layout =
            typeof options.overlayOptions === "function" ? options.overlayOptions() : options.overlayOptions;
          if (layout?.nonCapturing) onReady?.();
        },
      },
    );
  };
  return { custom, notify: ui.notify.bind(ui), dispose: () => restore?.() };
}
