import * as PiTui from "@earendil-works/pi-tui";

const PAGE_SIZE = 10;

export function getExplorerPageIndex(
  keybindings: PiTui.KeybindingsManager,
  data: string,
  index: number,
  count: number,
): number | undefined {
  if ("getSelectPageIndex" in PiTui) {
    return PiTui.getSelectPageIndex(keybindings, data, index, count, PAGE_SIZE);
  }
  if (keybindings.matches(data, "tui.select.pageUp")) return Math.max(0, index - PAGE_SIZE);
  if (keybindings.matches(data, "tui.select.pageDown")) return Math.min(Math.max(0, count - 1), index + PAGE_SIZE);
  return undefined;
}
