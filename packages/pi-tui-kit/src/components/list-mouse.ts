import type { Input, TuiMouseEvent, TuiMouseEventResult } from "@earendil-works/pi-tui";
import type { RenderHost } from "./contracts.js";

interface ListMouseLayout {
  width: number;
  inputFrameRow?: number;
  itemByFrameRow: ReadonlyMap<number, number>;
}

interface ListMouseActions {
  selectedIndex: number;
  itemCount: number;
  onSelect(index: number): void;
  onActivate(): TuiMouseEventResult;
}

export function createListMouseRouter(tui: RenderHost, input?: Input, inputOffset = 0) {
  let layout: ListMouseLayout | undefined;
  let rows: number;
  let pressed: number | "cancelled" | undefined;

  function cancelPress() {
    if (pressed !== undefined) pressed = "cancelled";
  }

  function invalidate() {
    cancelPress();
    layout = undefined;
  }

  function setLayout(next: ListMouseLayout) {
    if (layout && (layout.width !== next.width || rows !== tui.terminal.rows)) cancelPress();
    layout = next;
    rows = tui.terminal.rows;
  }

  function handleMouse(event: TuiMouseEvent, actions: ListMouseActions): TuiMouseEventResult | undefined {
    const previous = pressed;
    const click = event.button === "left" && event.type === "click";
    if (event.button === "left" && event.type === "press") pressed = "cancelled";
    if (click) {
      pressed = undefined;
      if (previous === "cancelled") return undefined;
    }
    if (!layout || event.width !== layout.width || rows !== tui.terminal.rows) {
      cancelPress();
      return undefined;
    }
    if (event.x < 0 || event.x >= layout.width) return undefined;
    if (input && event.y === layout.inputFrameRow) {
      if (event.x < inputOffset) return undefined;
      return input.handleMouse({
        ...event,
        x: event.x - inputOffset,
        y: 0,
        width: layout.width - inputOffset,
        height: 1,
      });
    }
    const mapped = layout.itemByFrameRow.get(event.y);
    if (mapped === undefined) return undefined;
    const index = click && typeof previous === "number" ? previous : mapped;
    if (index < 0 || index >= actions.itemCount) return undefined;
    if (event.type === "wheel" && event.wheelDelta) {
      const next = Math.max(
        0,
        Math.min(actions.itemCount - 1, actions.selectedIndex + (event.wheelDelta < 0 ? -1 : 1)),
      );
      const changed = next !== actions.selectedIndex;
      if (changed) {
        cancelPress();
        actions.onSelect(next);
      }
      return { handled: true, render: changed };
    }
    if (event.type === "move") return { handled: true };
    if (event.button !== "left") return undefined;
    if (event.type === "press") {
      pressed = index;
      const changed = index !== actions.selectedIndex;
      if (changed) actions.onSelect(index);
      return { handled: true, focus: true, render: changed };
    }
    if (click) {
      if (index !== actions.selectedIndex) actions.onSelect(index);
      return actions.onActivate();
    }
    return undefined;
  }

  return { setLayout, invalidate, handleMouse };
}
