import { stripVTControlCharacters } from "node:util";
import {
  type Focusable,
  fuzzyFilter,
  Input,
  Key,
  matchesKey,
  type SelectItem,
  type SelectList,
  truncateToWidth,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { MenuScreen, MenuSettingItem } from "../types.js";
import { createBrowseComponent } from "./browse.js";
import type {
  BrowseOptions,
  MenuKeybindings,
  MenuScreenComponent,
  MenuScreenComponentOptions,
  MultiSelectOptions,
} from "./contracts.js";
import { componentKeyAvailable, componentKeybindings } from "./host-input.js";
import { createInputComponent, type InputOptions } from "./input.js";
import { createListMouseRouter } from "./list-mouse.js";
import { createMultiSelectComponent } from "./multi-select.js";
import {
  actionMenuItemPresentation,
  actionMenuUnavailableDescription,
  createMenuSelectList,
  handleSearchInput,
  renderFrame,
  renderFrameLayout,
  restoreSearchInput,
  safeMenuText,
  selectedLabelFallback,
} from "./rendering.js";
import { createReviewComponent, type ReviewOptions } from "./review.js";
import { createSaveQueue } from "./save-queue.js";
import { renderSettingsRows } from "./settings-rows.js";

export { browseDialogLabel, browseDialogPages } from "./browse.js";
export type {
  MenuInputSubmit,
  MenuMultiSelectChange,
  MenuScreenComponent,
  MenuScreenComponentOptions,
  MenuScreenEvent,
  MenuSettingChange,
} from "./contracts.js";
export { prepareMenuScreenRendering } from "./mermaid.js";
export { actionMenuDialogLabel, safeMenuText } from "./rendering.js";
export { reviewDialogPages } from "./review.js";

const BRACKETED_PASTE_START = "\u001b[200~";
const BRACKETED_PASTE_END = "\u001b[201~";

export function createMenuScreenComponent<ScreenId extends string, ActionId extends string>(
  options: MenuScreenComponentOptions<ScreenId, ActionId>,
): MenuScreenComponent {
  const capturesViewportInput =
    options.screen.kind === "actions" ||
    options.screen.kind === "choice" ||
    options.screen.kind === "settings" ||
    options.screen.kind === "multiSelect" ||
    options.screen.kind === "browse";
  options = { ...options, keybindings: componentKeybindings(options.tui, options.keybindings, capturesViewportInput) };
  let component: MenuScreenComponent;
  switch (options.screen.kind) {
    case "actions":
      component = createActionsComponent(options as ActionsOptions<ScreenId, ActionId>);
      break;
    case "detail":
      component = createDetailComponent(options as DetailOptions<ScreenId, ActionId>);
      break;
    case "browse":
      component = createBrowseComponent(options as BrowseOptions<ScreenId, ActionId>);
      break;
    case "choice":
      component = createChoiceComponent(options as ChoiceOptions<ScreenId, ActionId>);
      break;
    case "settings":
      component = createSettingsComponent(options as SettingsOptions<ScreenId, ActionId>);
      break;
    case "input":
      component = createInputComponent(options as InputOptions<ScreenId, ActionId>);
      break;
    case "review":
      component = createReviewComponent(options as ReviewOptions<ScreenId, ActionId>);
      break;
    case "multiSelect":
      component = createMultiSelectComponent(options as MultiSelectOptions<ScreenId, ActionId>);
      break;
  }
  if (capturesViewportInput) component.capturesViewportInput = true;
  const render = component.render.bind(component);
  component.render = (width) => {
    if (Number.isFinite(width) && width >= 1) return render(Math.floor(width));
    if (capturesViewportInput) component.invalidate();
    return [];
  };
  Object.defineProperty(component, "__piTuiKitScreen", { value: true });
  return component;
}

type ActionsOptions<ScreenId extends string, ActionId extends string> = MenuScreenComponentOptions<
  ScreenId,
  ActionId
> & {
  screen: Extract<MenuScreen<ScreenId, ActionId>, { kind: "actions" }>;
};
type DetailOptions<ScreenId extends string, ActionId extends string> = MenuScreenComponentOptions<
  ScreenId,
  ActionId
> & {
  screen: Extract<MenuScreen<ScreenId, ActionId>, { kind: "detail" }>;
};
type ChoiceOptions<ScreenId extends string, ActionId extends string> = MenuScreenComponentOptions<
  ScreenId,
  ActionId
> & {
  screen: Extract<MenuScreen<ScreenId, ActionId>, { kind: "choice" }>;
};
type SettingsOptions<ScreenId extends string, ActionId extends string> = MenuScreenComponentOptions<
  ScreenId,
  ActionId
> & {
  screen: Extract<MenuScreen<ScreenId, ActionId>, { kind: "settings" }>;
};
function createActionsComponent<ScreenId extends string, ActionId extends string>(
  options: ActionsOptions<ScreenId, ActionId>,
): MenuScreenComponent {
  const items: SelectItem[] = options.screen.items.map((item) => ({
    value: item.id,
    ...actionMenuItemPresentation(item),
  }));
  const list = createMenuSelectList(items, 10, options.theme);
  setInitialSelection(list, items, options.selectedItemId);
  return commonListComponent(
    options,
    list,
    items,
    options.screen.lines ?? [],
    options.screen.hint ?? "back",
    (itemId) => {
      const source = options.screen.items.find((candidate) => candidate.id === itemId);
      if (!source?.disabled) options.onEvent({ kind: "activate", itemId });
    },
    (itemId) => {
      const source = options.screen.items.find((candidate) => candidate.id === itemId);
      if (!source) return [];
      const unavailable = actionMenuUnavailableDescription(source);
      return unavailable ? [unavailable] : [];
    },
  );
}

function createDetailComponent<ScreenId extends string, ActionId extends string>(
  options: DetailOptions<ScreenId, ActionId>,
): MenuScreenComponent {
  let disposed = false;
  return {
    render(width) {
      return renderFrame(
        options.screen.title,
        options.screen.lines,
        [],
        options.screen.hint ?? "back",
        width,
        options,
        { confirmAction: "", navigation: false },
      );
    },
    invalidate() {},
    handleInput(data) {
      if (disposed) return;
      if (matchesKey(data, Key.ctrl("c"))) options.onEvent({ kind: "close" });
      else if (options.keybindings.matches(data, "tui.select.cancel")) {
        options.onEvent({ kind: options.screen.hint ?? "back" });
      }
    },
    async waitForPending() {},
    dispose() {
      if (disposed) return;
      disposed = true;
      options.onDispose?.();
    },
  };
}

function createChoiceComponent<ScreenId extends string, ActionId extends string>(
  options: ChoiceOptions<ScreenId, ActionId>,
): MenuScreenComponent {
  const searchInput = new Input();
  const restoredSearchQuery = options.searchQuery ?? "";
  if (restoredSearchQuery) restoreSearchInput(searchInput, restoredSearchQuery);
  const allItems = options.screen.items.map((item) => {
    const current = item.id === options.screen.currentItemId ? " ✓ current" : "";
    const unavailable = item.disabled
      ? `unavailable${item.disabledReason ? `: ${safeMenuText(item.disabledReason)}` : ""}`
      : undefined;
    const label = safeMenuText(item.label);
    const description = item.description ? safeMenuText(item.description) : "";
    return {
      item,
      selectItem: {
        value: item.id,
        label: `${item.disabled ? "[-] " : ""}${label}${current}`,
        description:
          [unavailable, description].filter((value): value is string => Boolean(value)).join(" · ") || undefined,
      } satisfies SelectItem,
      searchText: [
        safeChoiceText(item.label),
        safeChoiceText(item.description ?? ""),
        safeChoiceText(item.searchText ?? ""),
      ]
        .filter(Boolean)
        .join(" "),
    };
  });
  let filteredItems = options.screen.enableSearch
    ? fuzzyFilter(allItems, searchInput.getValue(), (candidate) => candidate.searchText)
    : [...allItems];
  let selectedIndex = Math.max(
    0,
    filteredItems.findIndex(({ item }) => item.id === options.selectedItemId),
  );
  let restoreItemId: string | undefined;
  let disposed = false;
  let searchPasteActive = false;
  let searchPasteEndPrefix = "";
  const mouse = createListMouseRouter(options.tui, searchInput, 8);
  let list = createList();

  function pageSize() {
    return Math.min(filteredItems.length, options.screen.viewportSize ?? 10);
  }
  function createList() {
    const items = filteredItems.map(({ selectItem }) => selectItem);
    const next = createMenuSelectList(
      items,
      options.screen.viewportSize ?? 10,
      options.theme,
      options.screen.currentItemId,
    );
    setInitialSelection(next, items, filteredItems[selectedIndex]?.item.id);
    return next;
  }
  const selected = () => filteredItems[selectedIndex]?.item;
  const setSelectedIndex = (index: number, wrap: boolean, rememberUserSelection: boolean) => {
    if (filteredItems.length === 0) {
      selectedIndex = 0;
      return;
    }
    selectedIndex = wrap
      ? (index + filteredItems.length) % filteredItems.length
      : Math.max(0, Math.min(index, filteredItems.length - 1));
    if (rememberUserSelection) restoreItemId = undefined;
    list.setSelectedIndex(selectedIndex);
    const item = selected();
    if (item) options.onSelectionChange?.(item.id);
  };
  const move = (delta: number) => setSelectedIndex(selectedIndex + delta, true, true);
  const applyFilter = () => {
    if (!options.screen.enableSearch) return;
    const previouslySelectedId = selected()?.id;
    filteredItems = fuzzyFilter(allItems, searchInput.getValue(), (candidate) => candidate.searchText);
    if (filteredItems.length === 0) {
      if (previouslySelectedId) restoreItemId ??= previouslySelectedId;
      selectedIndex = 0;
      list = createList();
      return;
    }
    const previousIndex = filteredItems.findIndex(({ item }) => item.id === previouslySelectedId);
    if (previousIndex < 0 && previouslySelectedId) restoreItemId ??= previouslySelectedId;
    const restoreIndex = filteredItems.findIndex(({ item }) => item.id === restoreItemId);
    selectedIndex = restoreIndex >= 0 ? restoreIndex : Math.max(previousIndex, 0);
    if (restoreIndex >= 0) restoreItemId = undefined;
    list = createList();
    const item = selected();
    if (item) options.onSelectionChange?.(item.id);
  };
  const activate = () => {
    const item = selected();
    if (!item || item.disabled) return false;
    options.onEvent({ kind: "activate", itemId: item.id });
    return true;
  };
  const applySearchInput = (data: string) => {
    handleSearchInput(searchInput, data);
    options.onSearchQueryChange?.(searchInput.getValue());
    applyFilter();
  };
  const dispatchNonPasteInput = (data: string) => {
    if (matchesKey(data, Key.ctrl("c"))) {
      options.onEvent({ kind: "close" });
      return true;
    }
    if (options.keybindings.matches(data, "tui.select.cancel")) {
      options.onEvent({ kind: options.screen.hint ?? "back" });
      return true;
    }
    if (options.keybindings.matches(data, "tui.select.up")) move(-1);
    else if (options.keybindings.matches(data, "tui.select.down")) move(1);
    else if (options.keybindings.matches(data, "tui.select.pageUp")) {
      setSelectedIndex(selectedIndex - Math.max(1, pageSize()), false, true);
    } else if (options.keybindings.matches(data, "tui.select.pageDown")) {
      setSelectedIndex(selectedIndex + Math.max(1, pageSize()), false, true);
    } else if (matchesKey(data, Key.home)) setSelectedIndex(0, false, true);
    else if (matchesKey(data, Key.end)) {
      setSelectedIndex(filteredItems.length - 1, false, true);
    } else if (
      options.keybindings.matches(data, "tui.select.confirm") ||
      (!options.screen.enableSearch && data === " ")
    ) {
      return activate();
    } else if (options.screen.enableSearch) applySearchInput(data);
    return false;
  };
  const dispatchInput = (data: string) => {
    let remaining = data;
    while (remaining) {
      if (!options.screen.enableSearch) {
        dispatchNonPasteInput(remaining);
        return;
      }
      if (searchPasteActive) {
        const prefix = searchPasteEndPrefix;
        const combined = prefix + remaining;
        const end = combined.indexOf(BRACKETED_PASTE_END);
        const consumed = end < 0 ? remaining.length : Math.max(0, end + BRACKETED_PASTE_END.length - prefix.length);
        const pasteChunk = remaining.slice(0, consumed);
        if (pasteChunk) applySearchInput(pasteChunk);
        if (end < 0) {
          const prefixLength = trailingMarkerPrefixLength(combined, BRACKETED_PASTE_END);
          searchPasteEndPrefix = prefixLength > 0 ? combined.slice(-prefixLength) : "";
          return;
        }
        searchPasteActive = false;
        searchPasteEndPrefix = "";
        remaining = remaining.slice(consumed);
        continue;
      }
      const start = remaining.indexOf(BRACKETED_PASTE_START);
      if (start < 0) {
        dispatchNonPasteInput(remaining);
        return;
      }
      if (start > 0 && dispatchNonPasteInput(remaining.slice(0, start))) return;
      searchPasteActive = true;
      searchPasteEndPrefix = "";
      remaining = remaining.slice(start);
    }
  };
  const component: MenuScreenComponent & Partial<Focusable> = {
    render(width) {
      const safeWidth = Math.max(1, width);
      const selectedItem = selected();
      const listRows = list.render(safeWidth);
      const description = selectedItem?.description ? safeMenuText(selectedItem.description) : "";
      const selectedListRow =
        listRows[selectedIndex - listWindowStart(selectedIndex, filteredItems.length, pageSize())];
      const details = [
        ...selectedLabelFallback(filteredItems[selectedIndex]?.selectItem.label, selectedListRow),
        ...(selectedItem?.disabled && selectedItem.disabledReason
          ? [`Unavailable: ${safeMenuText(selectedItem.disabledReason)}`]
          : []),
        ...(description && !listRows.some((line) => stripVTControlCharacters(line).includes(description))
          ? [description]
          : []),
        ...(selectedItem?.details ?? []).map(safeMenuText),
      ];
      const detailRows = details.flatMap((line) => wrapTextWithAnsi(options.theme.fg("muted", line), safeWidth));
      const choices =
        allItems.length === 0
          ? [options.theme.fg("dim", "  No choices available")]
          : filteredItems.length === 0
            ? [options.theme.fg("dim", "  No matching choices; edit search")]
            : [...listRows, ...(detailRows.length > 0 ? ["", ...detailRows] : [])];
      const totalChoices = `${allItems.length} ${allItems.length === 1 ? "choice" : "choices"}`;
      const resultCount =
        filteredItems.length === allItems.length ? totalChoices : `${filteredItems.length} of ${totalChoices}`;
      const search = options.screen.enableSearch
        ? [...renderChoiceSearchInput(searchInput, safeWidth), options.theme.fg("dim", resultCount), ...choices]
        : choices;
      const frame = renderFrameLayout(
        options.screen.title,
        options.screen.lines ?? [],
        search,
        options.screen.hint ?? "back",
        safeWidth,
        options,
        {
          compactOverflowText:
            filteredItems.length > 1 ? `  (${selectedIndex + 1}/${filteredItems.length})` : undefined,
          confirmAction: "select",
          pinnedContentRows: options.screen.enableSearch ? 1 : 0,
          priorityTailRows: filteredItems.length === 0 ? 1 : detailRows.length,
        },
      );
      const listContentStart = options.screen.enableSearch ? 2 : 0;
      const visibleCount = Math.min(filteredItems.length, options.screen.viewportSize ?? 10);
      const viewportStart = listWindowStart(selectedIndex, filteredItems.length, visibleCount);
      mouse.setLayout({
        width: safeWidth,
        inputFrameRow: options.screen.enableSearch ? frameRowForContent(frame, 0) : undefined,
        itemByFrameRow: itemRowsForFrame(frame, listContentStart, viewportStart, visibleCount),
      });
      return frame.lines;
    },
    invalidate() {
      mouse.invalidate();
      list.invalidate();
      if (options.screen.enableSearch) searchInput.invalidate();
    },
    handleInput(data) {
      if (disposed) return;
      mouse.invalidate();
      dispatchInput(data);
      options.tui.requestRender();
    },
    handleMouse(event) {
      if (disposed) return undefined;
      return mouse.handleMouse(event, {
        selectedIndex,
        itemCount: filteredItems.length,
        onSelect: (index) => setSelectedIndex(index, false, true),
        onActivate: () => {
          activate();
          return { handled: true };
        },
      });
    },
    async waitForPending() {},
    dispose() {
      if (disposed) return;
      disposed = true;
      searchPasteActive = false;
      searchPasteEndPrefix = "";
      mouse.invalidate();
      options.onDispose?.();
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

function trailingMarkerPrefixLength(value: string, marker: string) {
  for (let length = Math.min(value.length, marker.length - 1); length > 0; length -= 1) {
    if (marker.startsWith(value.slice(-length))) return length;
  }
  return 0;
}

function safeChoiceText(value: unknown): string {
  return safeMenuText(stripVTControlCharacters(String(value)));
}

function renderChoiceSearchInput(input: Input, width: number): string[] {
  const prefix = "Search: ";
  const inputWidth = Math.max(1, width - visibleWidth(prefix));
  return input.render(inputWidth).map((line) => truncateToWidth(`${prefix}${line}`, width, ""));
}

function createSettingsComponent<ScreenId extends string, ActionId extends string>(
  options: SettingsOptions<ScreenId, ActionId>,
): MenuScreenComponent {
  const searchInput = new Input();
  const searchableItems = options.screen.items.map((item) => ({
    item,
    label: safeMenuText(item.label),
  }));
  if (options.searchQuery) restoreSearchInput(searchInput, options.searchQuery);
  let filteredItems = fuzzyFilter(searchableItems, searchInput.getValue(), (candidate) => candidate.label);
  const committed = new Map(options.screen.items.map((item) => [item.id, item.currentValue]));
  const displayed = new Map(committed);
  const revisions = new Map<string, number>();
  let selectedIndex = Math.max(
    0,
    filteredItems.findIndex(({ item }) => item.id === options.selectedItemId),
  );
  const saves = createSaveQueue(options);
  const mouse = createListMouseRouter(options.tui, searchInput);
  const selectedItem = () => filteredItems[selectedIndex]?.item;
  const select = (index: number) => {
    if (filteredItems.length === 0) return;
    selectedIndex = (index + filteredItems.length) % filteredItems.length;
    const item = selectedItem();
    if (item) options.onSelectionChange?.(item.id);
  };
  const applyFilter = () => {
    filteredItems = fuzzyFilter(searchableItems, searchInput.getValue(), (candidate) => candidate.label);
    options.onSearchQueryChange?.(searchInput.getValue());
    selectedIndex = 0;
    const item = selectedItem();
    if (item) options.onSelectionChange?.(item.id);
  };
  const activate = () => {
    const item = selectedItem();
    if (!item || item.disabled || saves.closed) return;
    const values = item.values ?? [item.currentValue];
    if (values.length === 0) return;
    const currentValue = displayed.get(item.id) ?? item.currentValue;
    const currentIndex = values.indexOf(currentValue);
    const value = values[(currentIndex + 1) % values.length] ?? currentValue;
    displayed.set(item.id, value);
    const revision = (revisions.get(item.id) ?? 0) + 1;
    revisions.set(item.id, revision);
    saves.enqueue(
      () =>
        options.onSettingChange?.({
          itemId: item.id,
          value,
          previousValue: committed.get(item.id) ?? item.currentValue,
        }),
      (accepted) => {
        if (accepted) committed.set(item.id, value);
        else if (revisions.get(item.id) === revision)
          displayed.set(item.id, committed.get(item.id) ?? item.currentValue);
      },
    );
  };
  const component: MenuScreenComponent & Focusable = {
    get focused() {
      return searchInput.focused;
    },
    set focused(value: boolean) {
      searchInput.focused = value;
    },
    render(width) {
      const safeWidth = Math.max(1, width);
      const settingsRows = renderSettingsRows(
        filteredItems,
        searchableItems,
        selectedIndex,
        displayed,
        safeWidth,
        options,
      );
      const content = [...searchInput.render(safeWidth), "", ...settingsRows.lines, ""];
      const frame = renderFrameLayout(
        options.screen.title,
        options.screen.lines ?? [],
        content,
        "back",
        safeWidth,
        options,
        {
          compactOverflowText:
            filteredItems.length > 1 ? `  (${selectedIndex + 1}/${filteredItems.length})` : undefined,
          confirmAction: "change",
          hint: settingsHint(options.keybindings, componentKeyAvailable(options.tui, "space", true)),
          pinnedContentRows: 1,
          priorityTailRows: settingsRows.priorityTailRows,
        },
      );
      mouse.setLayout({
        width: safeWidth,
        inputFrameRow: frameRowForContent(frame, 0),
        itemByFrameRow: itemRowsForFrame(frame, 2, settingsRows.viewportStart, settingsRows.visibleCount),
      });
      return frame.lines;
    },
    invalidate() {
      mouse.invalidate();
      searchInput.invalidate();
    },
    handleInput(data) {
      if (saves.closed) return;
      mouse.invalidate();
      if (matchesKey(data, Key.ctrl("c"))) saves.finish({ kind: "close" });
      else if (options.keybindings.matches(data, "tui.select.cancel")) {
        saves.finish({ kind: "back" });
      } else if (options.keybindings.matches(data, "tui.select.up")) {
        select(selectedIndex - 1);
      } else if (options.keybindings.matches(data, "tui.select.down")) {
        select(selectedIndex + 1);
      } else if (options.keybindings.matches(data, "tui.select.pageUp")) select(0);
      else if (options.keybindings.matches(data, "tui.select.pageDown")) {
        select(filteredItems.length - 1);
      } else if (options.keybindings.matches(data, "tui.select.confirm") || data === " ") {
        activate();
      } else {
        handleSearchInput(searchInput, data);
        applyFilter();
      }
      options.tui.requestRender();
    },
    handleMouse(event) {
      if (saves.closed) return undefined;
      return mouse.handleMouse(event, {
        selectedIndex,
        itemCount: filteredItems.length,
        onSelect: select,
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
  return component;
}

function settingsHint(keybindings: MenuKeybindings, spaceAvailable: boolean) {
  const confirmKeys = uniqueHintKeys([
    ...keybindings.getKeys("tui.select.confirm"),
    ...(spaceAvailable ? ["space"] : []),
  ]);
  const cancelKeys = uniqueHintKeys(keybindings.getKeys("tui.select.cancel").filter((key) => key !== "ctrl+c"));
  return [
    "Type to search",
    ...(confirmKeys ? [`${confirmKeys} to change`] : []),
    ...(cancelKeys ? [`${cancelKeys} to go back`] : []),
    "Ctrl+C to close",
  ].join(" · ");
}

function uniqueHintKeys(keys: readonly string[]) {
  return [...new Set(keys.map(displayHintKey).filter(Boolean))].join("/");
}

function displayHintKey(key: string) {
  if (key === "enter") return "Enter";
  if (key === "space") return "Space";
  if (key === "escape") return "Esc";
  if (key === "ctrl+c") return "Ctrl+C";
  if (key === "up") return "↑";
  if (key === "down") return "↓";
  return safeMenuText(key);
}

interface FrameContentLayout {
  contentRows: readonly { contentIndex: number; frameIndex: number }[];
}

function frameRowForContent(frame: FrameContentLayout, contentIndex: number) {
  return frame.contentRows.find((row) => row.contentIndex === contentIndex)?.frameIndex;
}

function itemRowsForFrame(
  frame: FrameContentLayout,
  contentStart: number,
  viewportStart: number,
  visibleCount: number,
) {
  return new Map(
    Array.from({ length: visibleCount }, (_, offset) => {
      const frameRow = frameRowForContent(frame, contentStart + offset);
      return frameRow === undefined ? undefined : ([frameRow, viewportStart + offset] as const);
    }).filter((entry): entry is readonly [number, number] => entry !== undefined),
  );
}

function listWindowStart(selectedIndex: number, itemCount: number, viewportSize: number) {
  if (itemCount <= viewportSize) return 0;
  return Math.max(0, Math.min(selectedIndex - Math.floor(viewportSize / 2), itemCount - viewportSize));
}

function commonListComponent<ScreenId extends string, ActionId extends string>(
  options: MenuScreenComponentOptions<ScreenId, ActionId>,
  list: SelectList,
  items: readonly SelectItem[],
  lines: readonly string[],
  destination: "back" | "close",
  onActivate: (itemId: string) => void,
  selectedDetails?: (itemId: string) => readonly string[],
): MenuScreenComponent {
  const initialIndex = Math.max(
    0,
    items.findIndex((item) => item.value === options.selectedItemId),
  );
  let selectedIndex = initialIndex;
  let disposed = false;
  const mouse = createListMouseRouter(options.tui);
  const select = (index: number, wrap: boolean) => {
    if (items.length === 0) return;
    selectedIndex = wrap ? (index + items.length) % items.length : Math.max(0, Math.min(index, items.length - 1));
    list.setSelectedIndex(selectedIndex);
    const itemId = items[selectedIndex]?.value;
    if (itemId) options.onSelectionChange?.(itemId);
  };
  return {
    render(width) {
      const safeWidth = Math.max(1, width);
      const selectedId = items[selectedIndex]?.value;
      const listRows = list.render(safeWidth);
      const selectedItem = items[selectedIndex];
      const description = selectedItem?.description;
      const selectedListRow =
        listRows[selectedIndex - listWindowStart(selectedIndex, items.length, Math.min(items.length, 10))];
      const details = [
        ...selectedLabelFallback(selectedItem?.label, selectedListRow),
        ...(selectedId ? (selectedDetails?.(selectedId) ?? []) : []),
        ...(description && !listRows.some((line) => stripVTControlCharacters(line).includes(description))
          ? [description]
          : []),
      ];
      const detailRows = details.flatMap((detail) =>
        wrapTextWithAnsi(options.theme.fg("muted", safeMenuText(detail)), safeWidth),
      );
      const content = [...listRows, ...(detailRows.length > 0 ? ["", ...detailRows] : [])];
      const frame = renderFrameLayout(options.screen.title, lines, content, destination, width, options, {
        compactOverflowText: items.length > 1 ? `  (${selectedIndex + 1}/${items.length})` : undefined,
        priorityTailRows: detailRows.length,
      });
      const visibleCount = Math.min(items.length, 10);
      mouse.setLayout({
        width: safeWidth,
        itemByFrameRow: itemRowsForFrame(
          frame,
          0,
          listWindowStart(selectedIndex, items.length, visibleCount),
          visibleCount,
        ),
      });
      return frame.lines;
    },
    invalidate() {
      mouse.invalidate();
      list.invalidate();
    },
    handleInput(data) {
      if (disposed) return;
      mouse.invalidate();
      if (matchesKey(data, Key.ctrl("c"))) {
        options.onEvent({ kind: "close" });
        return;
      }
      if (options.keybindings.matches(data, "tui.select.cancel")) {
        options.onEvent({ kind: destination });
        return;
      }
      if (options.keybindings.matches(data, "tui.select.up")) select(selectedIndex - 1, true);
      else if (options.keybindings.matches(data, "tui.select.down")) {
        select(selectedIndex + 1, true);
      } else if (options.keybindings.matches(data, "tui.select.pageUp")) {
        select(selectedIndex - Math.max(1, Math.min(items.length, 10)), false);
      } else if (options.keybindings.matches(data, "tui.select.pageDown")) {
        select(selectedIndex + Math.max(1, Math.min(items.length, 10)), false);
      } else if (matchesKey(data, Key.home)) select(0, false);
      else if (matchesKey(data, Key.end)) select(items.length - 1, false);
      else if (options.keybindings.matches(data, "tui.select.confirm")) {
        const itemId = items[selectedIndex]?.value;
        if (itemId) onActivate(itemId);
      }
      options.tui.requestRender();
    },
    handleMouse(event) {
      if (disposed) return undefined;
      return mouse.handleMouse(event, {
        selectedIndex,
        itemCount: items.length,
        onSelect: (index) => select(index, false),
        onActivate: () => {
          const itemId = items[selectedIndex]?.value;
          if (itemId) onActivate(itemId);
          return { handled: true };
        },
      });
    },
    async waitForPending() {},
    dispose() {
      if (disposed) return;
      disposed = true;
      mouse.invalidate();
      options.onDispose?.();
    },
  };
}

function setInitialSelection(list: SelectList, items: readonly SelectItem[], selectedId?: string) {
  if (!selectedId) return;
  const index = items.findIndex((item) => item.value === selectedId);
  if (index >= 0) list.setSelectedIndex(index);
}

export function settingForAction<ActionId extends string>(
  screen: Extract<MenuScreen<string, ActionId>, { kind: "settings" }>,
  itemId: string,
): MenuSettingItem<ActionId> | undefined {
  return screen.items.find((item) => item.id === itemId);
}
