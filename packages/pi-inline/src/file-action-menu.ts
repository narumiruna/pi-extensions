import { type EventBus, type ExtensionContext, getSelectListTheme, type Theme } from "@earendil-works/pi-coding-agent";
import { SelectList, type TuiAltScreen, visibleWidth } from "@earendil-works/pi-tui";

export function requestViewer(events: EventBus, session: ExtensionContext["sessionManager"], href: string) {
  let open: (() => void) | undefined;
  let collecting = true;
  try {
    events.emit("files:viewer-offer:v1", {
      session,
      href,
      offer(candidate: () => void) {
        if (collecting && !open && typeof candidate === "function") open = candidate;
      },
    });
  } finally {
    collecting = false;
  }
  return open;
}

interface FileActions {
  col: number;
  row: number;
  copy(): void;
  open(): void;
  isCurrent(): boolean;
  onClose(): void;
}

export function showFileActionMenu(tui: TuiAltScreen, theme: Theme, actions: FileActions) {
  const { columns, rows } = tui.terminal;
  const below = rows - actions.row - 1;
  const above = actions.row;
  const space = Math.max(below, above);
  const contentWidth = 18;
  const framed = columns >= contentWidth + 2 && space >= 4;
  const width = framed ? contentWidth + 2 : contentWidth;
  const height = framed ? 4 : 2;
  if (columns < width || space < height) {
    tui.flash("Not enough room for file actions");
    return;
  }
  const col = Math.min(actions.col, columns - width);
  const row = below >= height ? actions.row + 1 : actions.row - height;
  const list = new SelectList(
    [
      { value: "copy", label: "Copy path" },
      { value: "open", label: "Open in window" },
    ],
    2,
    getSelectListTheme(),
  );
  let closed = false;
  function dismiss() {
    if (closed) return;
    closed = true;
    handle.hide();
    actions.onClose();
  }
  function current() {
    return !closed && handle.isFocused() && actions.isCurrent();
  }
  function validate() {
    if (!current()) dismiss();
  }
  list.onCancel = dismiss;
  list.onSelect = ({ value }) => {
    const valid = current();
    dismiss();
    if (valid) {
      if (value === "copy") actions.copy();
      else actions.open();
    }
  };
  const border = (text: string) => theme.fg("border", text);
  const handle = tui.showOverlay(
    {
      render(available) {
        queueMicrotask(validate);
        if (closed || available < width || columns !== tui.terminal.columns || rows !== tui.terminal.rows) return [];
        const lines = list.render(contentWidth).map((line) => line + " ".repeat(contentWidth - visibleWidth(line)));
        if (!framed) return lines;
        const rule = "─".repeat(contentWidth);
        return [border(`╭${rule}╮`), ...lines.map((line) => border("│") + line + border("│")), border(`╰${rule}╯`)];
      },
      invalidate: () => list.invalidate(),
      handleInput(data) {
        if (!current()) return dismiss();
        list.handleInput(data);
        tui.requestRender();
      },
      handleMouse(event) {
        if (!current() || event.type === "wheel") dismiss();
        else {
          const y = event.y - (framed ? 1 : 0);
          if (y >= 0 && y < 2 && (!framed || (event.x > 0 && event.x < width - 1))) {
            return list.handleMouse({ ...event, y }) ?? { handled: true };
          }
        }
        return { handled: true };
      },
    },
    { col, row, width },
  );
  return {
    dismiss,
    validate,
    observe(mouse: string) {
      const press = /^(\d+);(\d+);(\d+)M$/.exec(mouse);
      if (!press) return;
      const button = Number(press[1]);
      if (button & 32) return;
      const x = Number(press[2]) - 1;
      const y = Number(press[3]) - 1;
      if (button & 64 || x < col || x >= col + width || y < row || y >= row + height) dismiss();
    },
  };
}
