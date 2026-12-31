import {
  type Focusable,
  fuzzyFilter,
  Input,
  Key,
  matchesKey,
  truncateToWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { ActionMenuItem, MenuMultiSelectItem } from "../types.js";
import type { MenuScreenComponent, MultiSelectOptions } from "./contracts.js";
import { createListMouseRouter } from "./list-mouse.js";
import {
  actionMenuItemPresentation,
  actionMenuUnavailableDescription,
  handleSearchInput,
  renderFrameLayout,
  restoreSearchInput,
  safeMenuText,
} from "./rendering.js";
import { createSaveQueue } from "./save-queue.js";

type ToggleRow = { kind: "toggle"; item: MenuMultiSelectItem };
type ActionRow<ScreenId extends string, ActionId extends string> = {
  kind: "action";
  item: ActionMenuItem<ScreenId, ActionId>;
};
type MultiSelectRow<ScreenId extends string, ActionId extends string> = ToggleRow | ActionRow<ScreenId, ActionId>;

export function createMultiSelectComponent<ScreenId extends string, ActionId extends string>(
  options: MultiSelectOptions<ScreenId, ActionId>,
): MenuScreenComponent {
  const searchInput = new Input();
  const toggleRows: ToggleRow[] = options.screen.items.map((item) => ({ kind: "toggle", item }));
  const actionRows: ActionRow<ScreenId, ActionId>[] = (options.screen.actions ?? []).map((item) => ({
    kind: "action",
    item,
  }));
  const pinnedAction = actionRows.find(({ item }) => item.id === options.screen.pinnedActionId);
  const searchableRows = toggleRows.map((row) => ({
    row,
    text: [safeMenuText(row.item.label), safeMenuText(row.item.searchText ?? "")].filter(Boolean).join(" "),
  }));
  let rows: MultiSelectRow<ScreenId, ActionId>[] = [...toggleRows, ...actionRows];
  const selected = new Set(options.screen.items.filter((item) => item.selected).map((item) => item.id));
  const committedSelected = new Map<string, boolean>();
  const setSelected = (id: string, value: boolean) => {
    if (value) selected.add(id);
    else selected.delete(id);
  };
  const revisions = new Map<string, number>();
  let selectedIndex = Math.max(
    0,
    rows.findIndex(({ item }) => item.id === options.selectedItemId),
  );
  if (pinnedAction && (toggleRows.length === 0 || rows[selectedIndex] === pinnedAction)) {
    selectedIndex = toggleRows.length ? 0 : -1;
  }
  let restoreItemId: string | undefined;
  const saves = createSaveQueue(options);
  const mouse = createListMouseRouter(options.tui, searchInput);
  const selectedRow = () => rows[selectedIndex];
  const setSelectedIndex = (index: number, rememberUserSelection: boolean) => {
    if (rows.length === 0) {
      selectedIndex = 0;
      return;
    }
    selectedIndex = Math.max(0, Math.min(index, rows.length - 1));
    const row = selectedRow();
    if (!row) return;
    if (rememberUserSelection) restoreItemId = undefined;
    options.onSelectionChange?.(row.item.id);
  };
  const selectIndex = (index: number) => setSelectedIndex(index, true);
  const move = (delta: number) => {
    if (rows.length === 0) return;
    if (selectedIndex < 0) selectIndex(delta < 0 ? rows.length - 1 : 0);
    else selectIndex((selectedIndex + delta + rows.length) % rows.length);
  };
  const applyFilter = () => {
    if (!options.screen.enableSearch) return;
    const previous = selectedRow();
    const previouslySelectedId = pinnedAction && previous?.kind === "action" ? undefined : previous?.item.id;
    const filteredRows = fuzzyFilter(searchableRows, searchInput.getValue(), (candidate) => candidate.text).map(
      (candidate) => candidate.row,
    );
    rows = [...filteredRows, ...actionRows];
    if (rows.length === 0 || (pinnedAction && filteredRows.length === 0)) {
      if (previouslySelectedId) restoreItemId ??= previouslySelectedId;
      selectedIndex = -1;
      return;
    }
    const previousIndex = rows.findIndex((row) => row.item.id === previouslySelectedId);
    if (previousIndex < 0 && previouslySelectedId) restoreItemId ??= previouslySelectedId;
    const restoreIndex = rows.findIndex((row) => row.item.id === restoreItemId);
    const nextIndex = restoreIndex >= 0 ? restoreIndex : Math.max(previousIndex, 0);
    if (restoreIndex >= 0) restoreItemId = undefined;
    setSelectedIndex(nextIndex, false);
  };
  if (pinnedAction && options.screen.enableSearch && options.searchQuery) {
    restoreSearchInput(searchInput, options.searchQuery);
    applyFilter();
  }
  const activate = () => {
    const row = selectedRow();
    if (!row || row.item.disabled) return;
    restoreItemId = undefined;
    if (row.kind === "action") {
      saves.finish({ kind: "activate", itemId: row.item.id });
      return;
    }
    const item = row.item;
    const previousSelected = selected.has(item.id);
    const nextSelected = !previousSelected;
    setSelected(item.id, nextSelected);
    const revision = (revisions.get(item.id) ?? 0) + 1;
    revisions.set(item.id, revision);
    saves.enqueue(
      () => options.onMultiSelectChange?.({ itemId: item.id, selected: nextSelected, previousSelected }),
      (accepted) => {
        if (accepted) committedSelected.set(item.id, nextSelected);
        else if (revisions.get(item.id) === revision) {
          setSelected(item.id, committedSelected.get(item.id) ?? item.selected);
        }
      },
    );
  };
  const component: MenuScreenComponent & Partial<Focusable> = {
    render(width) {
      const safeWidth = Math.max(1, width);
      const requestedViewport = options.screen.viewportSize ?? 13;
      const pinnedIndex = pinnedAction ? rows.indexOf(pinnedAction) : -1;
      const scrolling = pinnedAction ? rows.filter((row) => row !== pinnedAction) : rows;
      const cursor = pinnedAction && selectedIndex > pinnedIndex ? selectedIndex - 1 : selectedIndex;
      const capacity = pinnedAction ? Math.max(1, requestedViewport - 1) : requestedViewport;
      const viewportSize = Math.min(capacity, scrolling.length);
      const start = Math.max(0, Math.min(cursor - Math.floor(viewportSize / 2), scrolling.length - viewportSize));
      const visibleRows = scrolling.slice(start, start + viewportSize).map((row, offset) => {
        const index = start + offset;
        return { row, index: pinnedAction && index >= pinnedIndex ? index + 1 : index };
      });
      if (pinnedAction) visibleRows.push({ row: pinnedAction, index: pinnedIndex });
      const rowContent = visibleRows.map(({ row, index }) => {
        const isSelected = index === selectedIndex;
        const prefix = isSelected ? "› " : "  ";
        let label: string;
        if (row.kind === "action") {
          const suffix = ` (${selected.size})`;
          const count = row === pinnedAction && safeWidth >= prefix.length + 2 + suffix.length ? suffix : "";
          const text = `${prefix}${actionMenuItemPresentation(row.item).label}`;
          label = truncateToWidth(text, safeWidth - count.length, safeWidth > 1 ? "…" : "") + count;
        } else {
          const mark = row.item.disabled ? "[-]" : selected.has(row.item.id) ? "[x]" : "[ ]";
          label = `${prefix}${mark} ${safeMenuText(row.item.label)}${row.item.disabled ? " (unavailable)" : ""}`;
        }
        if (isSelected) return options.theme.fg("accent", label);
        return row.item.disabled ? options.theme.fg("dim", label) : label;
      });
      if (visibleRows.length < rows.length && selectedIndex >= 0) {
        rowContent.push(options.theme.fg("dim", `  (${selectedIndex + 1}/${rows.length})`));
      }
      const row = selectedRow();
      const descriptions = row
        ? row.kind === "action"
          ? [actionMenuUnavailableDescription(row.item), actionMenuItemPresentation(row.item).description].filter(
              (value): value is string => Boolean(value),
            )
          : [
              row.item.description,
              row.item.disabled
                ? row.item.disabledReason
                  ? `Unavailable: ${row.item.disabledReason}`
                  : "Unavailable"
                : undefined,
            ].filter((value): value is string => Boolean(value))
        : [];
      const descriptionRows = descriptions.flatMap((description) =>
        wrapTextWithAnsi(options.theme.fg("dim", `  ${safeMenuText(description)}`), safeWidth),
      );
      if (descriptionRows.length > 0) rowContent.push("", ...descriptionRows);
      const hasMatchingItems = rows.some((candidate) => candidate.kind === "toggle");
      const searchEmptyStateRows =
        options.screen.enableSearch && (options.screen.items.length === 0 || !hasMatchingItems) ? 1 : 0;
      const content = options.screen.enableSearch
        ? [
            ...searchInput.render(safeWidth),
            "",
            ...(options.screen.items.length === 0
              ? [options.theme.fg("dim", "  No items available")]
              : !hasMatchingItems
                ? [options.theme.fg("dim", "  No matching items")]
                : []),
            ...rowContent,
            ...(hasMatchingItems ? [options.theme.fg("dim", "Type to search")] : []),
          ]
        : rowContent;
      const rowContentStart = options.screen.enableSearch ? 2 + searchEmptyStateRows : 0;
      const frame = renderFrameLayout(
        options.screen.title,
        options.screen.lines ?? [],
        content,
        options.screen.hint ?? "back",
        width,
        options,
        {
          compactOverflowText: rows.length > 1 && row ? `  (${selectedIndex + 1}/${rows.length})` : undefined,
          confirmAction: pinnedAction && !row ? "" : row?.kind === "action" ? "select" : "toggle",
          pinnedActionRow: pinnedAction ? rowContentStart + viewportSize : undefined,
          pinnedContentRows: options.screen.enableSearch ? (hasMatchingItems ? 1 : 2) : 0,
          priorityTailRows: descriptionRows.length + (options.screen.enableSearch && hasMatchingItems ? 1 : 0),
        },
      );
      mouse.setLayout({
        width: safeWidth,
        inputFrameRow: options.screen.enableSearch
          ? frame.contentRows.find(({ contentIndex }) => contentIndex === 0)?.frameIndex
          : undefined,
        itemByFrameRow: new Map(
          visibleRows.flatMap(({ index }, offset) => {
            const frameRow = frame.contentRows.find(
              ({ contentIndex }) => contentIndex === rowContentStart + offset,
            )?.frameIndex;
            return frameRow === undefined ? [] : [[frameRow, index] as const];
          }),
        ),
      });
      return frame.lines;
    },
    invalidate() {
      mouse.invalidate();
      if (options.screen.enableSearch) searchInput.invalidate();
    },
    handleInput(data) {
      if (saves.closed) return;
      mouse.invalidate();
      if (matchesKey(data, Key.ctrl("c"))) saves.finish({ kind: "close" });
      else if (options.keybindings.matches(data, "tui.select.cancel")) {
        saves.finish({ kind: options.screen.hint ?? "back" });
      } else if (options.keybindings.matches(data, "tui.select.up")) move(-1);
      else if (options.keybindings.matches(data, "tui.select.down")) move(1);
      else if (options.keybindings.matches(data, "tui.select.pageUp")) {
        selectIndex(selectedIndex - (options.screen.viewportSize ?? 13));
      } else if (options.keybindings.matches(data, "tui.select.pageDown")) {
        selectIndex(selectedIndex + (options.screen.viewportSize ?? 13));
      } else if (options.keybindings.matches(data, "tui.select.confirm") || data === " ") {
        activate();
      } else if (options.screen.enableSearch) {
        const previousQuery = searchInput.getValue();
        handleSearchInput(searchInput, data);
        const query = searchInput.getValue();
        if (pinnedAction && query !== previousQuery) options.onSearchQueryChange?.(query);
        if (!pinnedAction || query !== previousQuery) applyFilter();
      }
      options.tui.requestRender();
    },
    handleMouse(event) {
      if (saves.closed) return undefined;
      return mouse.handleMouse(event, {
        selectedIndex,
        itemCount: rows.length,
        onSelect(index) {
          if (event.type === "press" && pinnedAction && rows[index] === pinnedAction) return;
          selectIndex(index);
        },
        onActivate: () => {
          activate();
          return { handled: true };
        },
      });
    },
    waitForPending: saves.waitForPending,
    dispose() {
      mouse.invalidate();
      saves.dispose();
    },
  };
  if (options.screen.enableSearch) {
    Object.defineProperty(component, "focused", {
      get: () => searchInput.focused,
      set: (value: boolean) => {
        searchInput.focused = value;
      },
    });
  }
  return component;
}
