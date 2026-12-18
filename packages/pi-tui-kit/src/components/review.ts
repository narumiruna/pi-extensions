import { stripVTControlCharacters } from "node:util";
import {
  type Focusable,
  Key,
  matchesKey,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import type { FloatingScrollMetrics } from "../floating-frame.js";
import type { MenuScreen, ReviewScreen } from "../types.js";
import type { MenuKeybindings, MenuScreenComponent, MenuScreenComponentOptions } from "./contracts.js";
import { createDocumentCopy } from "./document-copy.js";
import {
  createDocumentLineCache,
  type DocumentPresentation,
  documentDialogPages,
  RPC_DOCUMENT_LINE_WIDTH,
  RPC_DOCUMENT_PAGE_SIZE,
} from "./document-formatting.js";
import {
  DOCUMENT_SEARCH_ACTIVATE_KEY,
  DocumentSearchController,
  documentSearchActionMatches,
  documentSearchActivationAvailable,
} from "./document-search.js";
import { componentKeyAvailable, componentKeybindings } from "./host-input.js";
import { componentRows, fitCompactHintSegments, menuHint, renderHorizontalRule, safeMenuText } from "./rendering.js";

const DEFAULT_REVIEW_VIEWPORT_SIZE = 14;
const MIN_FRAMED_ROWS = 5;

export type ReviewOptions<ScreenId extends string, ActionId extends string> = MenuScreenComponentOptions<
  ScreenId,
  ActionId
> & {
  screen: Extract<MenuScreen<ScreenId, ActionId>, { kind: "review" }>;
  capturesViewportInput?: boolean;
  copySelection?(): void;
};

interface ReviewComponent extends MenuScreenComponent, Partial<Focusable> {
  filterSearchInput(data: string, paste: boolean): string | undefined;
  scrollMetrics(): FloatingScrollMetrics | undefined;
  scrollTo(offset: number): void;
  render(width: number, floatingBodyRows?: number): string[];
}

export function createReviewComponent<ScreenId extends string, ActionId extends string>(
  options: ReviewOptions<ScreenId, ActionId>,
): ReviewComponent {
  const capturesViewportInput = options.capturesViewportInput ?? false;
  options = {
    ...options,
    keybindings: componentKeybindings(
      options.tui,
      options.keybindings,
      capturesViewportInput,
      capturesViewportInput ? Key.ctrl("c") : undefined,
    ),
  };
  let scrollOffset = 0;
  let lastMaximumScroll = 0;
  let lastViewportSize = reviewViewportSize(options.screen);
  let lastAvailableRows = options.tui.terminal.rows;
  let lastSearchActive = false;
  let disposed = false;
  let focused = false;
  let lastLines: readonly string[] = [];
  let lastSoftWrapAfter: readonly boolean[] = [];
  let lastIgnoreLeadingWhitespace: readonly boolean[] = [];
  let lastSearchSources: DocumentPresentation["searchSources"] = [];
  let mouseLayout:
    | {
        metrics: FloatingScrollMetrics;
        width: number;
        searchFrameRow?: number;
      }
    | undefined;
  let fullWidthLineCount:
    | {
        width: number;
        content: string;
        format: ReviewScreen<ActionId>["format"];
        count: number;
      }
    | undefined;
  const documentLineCache = createDocumentLineCache(options.theme, Boolean(options.screen.enableSearch));
  const search = options.screen.enableSearch ? new DocumentSearchController() : undefined;
  const searchActivationAvailable = Boolean(
    search &&
      componentKeyAvailable(options.tui, DOCUMENT_SEARCH_ACTIVATE_KEY, capturesViewportInput) &&
      documentSearchActivationAvailable(options.keybindings, Boolean(options.screen.confirm)),
  );

  const copy = createDocumentCopy({
    ...options,
    includeConfirm: Boolean(options.screen.confirm),
    searchEnabled: searchActivationAvailable,
    document: () =>
      options.screen.copy
        ? { owner: options.screen, action: options.screen.copy, content: options.screen.content }
        : undefined,
  });
  const finish: typeof options.onEvent = (event) => {
    copy.cancel();
    options.onEvent(event);
  };
  const moveTo = (offset: number) => {
    scrollOffset = Math.max(0, Math.min(offset, lastMaximumScroll));
    options.tui.requestRender();
  };
  const moveToMatch = (row: number | undefined) => {
    if (row === undefined) return;
    if (row < scrollOffset) moveTo(row);
    else if (row >= scrollOffset + lastViewportSize) moveTo(row - lastViewportSize + 1);
  };

  const component: ReviewComponent = {
    ...(capturesViewportInput ? { capturesViewportInput } : {}),
    filterSearchInput(data, paste) {
      if (!search?.active) return;
      return paste ? search.filterPaste(data) : data;
    },
    scrollMetrics: () => mouseLayout?.metrics,
    scrollTo: moveTo,
    render(width, floatingBodyRows) {
      if (!Number.isFinite(width) || width <= 0) {
        mouseLayout = undefined;
        return [];
      }
      const safeWidth = Math.max(1, Math.floor(width));
      const hasOuterFrame = floatingBodyRows !== undefined;
      const searchActive = search?.active ?? false;
      const availableRows = floatingBodyRows ?? options.tui.terminal.rows;
      const prepared = prepareReviewChrome({
        screen: options.screen,
        searchEnabled: searchActivationAvailable,
        searchActive,
        copyHint: copy.hint(searchActive),
        alwaysShowHardCancel: capturesViewportInput,
        width: safeWidth,
        availableRows,
        hasOuterFrame,
        theme: options.theme,
        keybindings: options.keybindings,
      });
      const maximumViewportFor = (lineCount: number) =>
        options.screen.viewportSize === "adaptive"
          ? undefined
          : Math.min(reviewViewportSize(options.screen), lineCount);
      let presentation: DocumentPresentation;
      let allLines: readonly string[];
      if (hasOuterFrame && safeWidth >= 2) {
        let fullPresentation: DocumentPresentation | undefined;
        let fullLines: readonly string[] | undefined;
        let fullCount: number;
        if (
          fullWidthLineCount &&
          fullWidthLineCount.width === safeWidth &&
          fullWidthLineCount.content === options.screen.content &&
          fullWidthLineCount.format === options.screen.format
        ) {
          fullCount = fullWidthLineCount.count;
        } else {
          fullPresentation = documentLineCache.presentation(options.screen.content, options.screen.format, safeWidth);
          fullLines = nonEmptyDocumentLines(fullPresentation.lines);
          fullCount = fullLines.length;
          fullWidthLineCount = {
            width: safeWidth,
            content: options.screen.content,
            format: options.screen.format,
            count: fullCount,
          };
        }
        const fullChrome = resolveReviewChrome(prepared, fullCount, maximumViewportFor(fullCount));
        if (fullChrome.viewportSize > 0 && fullCount > fullChrome.viewportSize) {
          presentation = documentLineCache.presentation(options.screen.content, options.screen.format, safeWidth - 1);
          allLines = nonEmptyDocumentLines(presentation.lines);
        } else {
          presentation =
            fullPresentation ??
            documentLineCache.presentation(options.screen.content, options.screen.format, safeWidth);
          allLines = fullLines ?? nonEmptyDocumentLines(presentation.lines);
        }
      } else {
        presentation = documentLineCache.presentation(options.screen.content, options.screen.format, safeWidth);
        allLines = nonEmptyDocumentLines(presentation.lines);
      }
      lastLines = allLines.length > 0 ? presentation.searchLines : [];
      lastSoftWrapAfter = allLines.length > 0 ? presentation.softWrapAfter : [];
      lastIgnoreLeadingWhitespace = allLines.length > 0 ? presentation.ignoreLeadingWhitespace : [];
      lastSearchSources = allLines.length > 0 ? presentation.searchSources : [];
      const searchRebuilt = search?.updateLines(
        lastLines,
        lastSoftWrapAfter,
        lastIgnoreLeadingWhitespace,
        lastSearchSources,
      );
      const layoutChanged =
        Boolean(searchRebuilt) || availableRows !== lastAvailableRows || searchActive !== lastSearchActive;
      const frameOptions: AdaptiveReviewFrameOptions<ActionId> = {
        prepared,
        allLines: search?.highlight(allLines, options.theme) ?? allLines,
        searchLine: searchActive ? search?.render(safeWidth) : undefined,
        width: safeWidth,
        maximumViewportSize: maximumViewportFor(allLines.length),
        scrollOffset,
        theme: options.theme,
      };
      let frame = renderAdaptiveReviewFrame(frameOptions);
      if (
        (layoutChanged || frame.viewportSize !== lastViewportSize) &&
        searchActive &&
        search?.currentRow !== undefined
      ) {
        const correctedOffset = keepRowVisible(frame.scrollOffset, search.currentRow, Math.max(1, frame.viewportSize));
        if (correctedOffset !== frame.scrollOffset) {
          frame = renderAdaptiveReviewFrame({ ...frameOptions, scrollOffset: correctedOffset });
        }
      }
      lastAvailableRows = availableRows;
      lastSearchActive = searchActive;
      scrollOffset = frame.scrollOffset;
      lastMaximumScroll = frame.maximumScroll;
      lastViewportSize = frame.viewportSize;
      mouseLayout = {
        metrics: {
          trackRow: frame.documentStartRow,
          trackRows: frame.documentEndRow - frame.documentStartRow,
          offset: frame.scrollOffset,
          total: allLines.length,
          viewport: frame.viewportSize,
        },
        width: safeWidth,
        searchFrameRow: frame.searchFrameRow,
      };
      return frame.lines;
    },
    invalidate() {
      mouseLayout = undefined;
      fullWidthLineCount = undefined;
      documentLineCache.invalidate();
      search?.invalidate();
    },
    handleInput(data) {
      if (disposed) return;
      if (search?.active) {
        const routed = search.routeInput(
          data,
          (outsidePaste) => {
            if (matchesKey(outsidePaste, Key.ctrl("c"))) {
              finish({ kind: "close" });
              return false;
            }
            if (options.keybindings.matches(outsidePaste, "tui.altScreen.searchClose")) {
              search.close();
              options.tui.requestRender();
              return false;
            }
            if (options.keybindings.matches(outsidePaste, "tui.altScreen.searchNext")) {
              moveToMatch(search.next());
              options.tui.requestRender();
            } else if (options.keybindings.matches(outsidePaste, "tui.altScreen.searchPrevious")) {
              moveToMatch(search.previous());
              options.tui.requestRender();
            } else if (options.keybindings.matches(outsidePaste, "tui.select.up")) {
              moveTo(scrollOffset - 1);
            } else if (options.keybindings.matches(outsidePaste, "tui.select.down")) {
              moveTo(scrollOffset + 1);
            } else if (options.keybindings.matches(outsidePaste, "tui.select.pageUp")) {
              moveTo(scrollOffset - lastViewportSize);
            } else if (options.keybindings.matches(outsidePaste, "tui.select.pageDown")) {
              moveTo(scrollOffset + lastViewportSize);
            } else {
              if (search.handleInput(outsidePaste)) moveToMatch(search.currentRow);
              options.tui.requestRender();
            }
            return true;
          },
          (outsidePaste) =>
            matchesKey(outsidePaste, Key.ctrl("c")) || documentSearchActionMatches(options.keybindings, outsidePaste),
        );
        if (routed.changed && !routed.stopped) {
          moveToMatch(search.currentRow);
          options.tui.requestRender();
        }
        return;
      }
      if (matchesKey(data, Key.ctrl("c"))) finish({ kind: "close" });
      else if (options.keybindings.matches(data, "tui.select.cancel")) {
        finish({ kind: options.screen.hint ?? "back" });
      } else if (options.keybindings.matches(data, "tui.select.up")) {
        moveTo(scrollOffset - 1);
      } else if (options.keybindings.matches(data, "tui.select.down")) {
        moveTo(scrollOffset + 1);
      } else if (options.keybindings.matches(data, "tui.select.pageUp")) {
        moveTo(scrollOffset - lastViewportSize);
      } else if (options.keybindings.matches(data, "tui.select.pageDown")) {
        moveTo(scrollOffset + lastViewportSize);
      } else if (matchesKey(data, Key.home)) moveTo(0);
      else if (matchesKey(data, Key.end)) moveTo(lastMaximumScroll);
      else if (options.screen.confirm && options.keybindings.matches(data, "tui.select.confirm")) {
        finish({ kind: "activate", itemId: options.screen.confirm.id });
      } else if (search && searchActivationAvailable && matchesKey(data, DOCUMENT_SEARCH_ACTIVATE_KEY)) {
        search.activate(lastLines, lastSoftWrapAfter, lastIgnoreLeadingWhitespace, lastSearchSources, scrollOffset);
        options.tui.requestRender();
      } else if (
        !options.screen.copy &&
        options.copySelection &&
        options.keybindings.matches(data, "app.message.copy")
      ) {
        options.copySelection();
      } else copy.handleInput(data);
    },
    handleMouse(event) {
      if (disposed || !mouseLayout || event.width !== mouseLayout.width) return undefined;
      if (search?.active && event.y === mouseLayout.searchFrameRow) {
        const inputWidth = Math.max(1, mouseLayout.width - 6);
        if (event.x < 6 || event.x >= 6 + inputWidth) return undefined;
        return search.input.handleMouse({ ...event, x: event.x - 6, y: 0, width: inputWidth, height: 1 });
      }
      return routeDocumentWheel(event);
    },
    waitForPending: () => copy.waitForPending(),
    dispose() {
      if (disposed) return;
      disposed = true;
      copy.dispose();
      mouseLayout = undefined;
      fullWidthLineCount = undefined;
      search?.dispose();
      options.onDispose?.();
    },
  };
  if (search) {
    Object.defineProperty(component, "focused", {
      get: () => focused,
      set: (value: boolean) => {
        focused = value;
        search.focused = value;
      },
      enumerable: true,
    });
  }
  function routeDocumentWheel(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (!mouseLayout || event.type !== "wheel" || !event.wheelDelta) return undefined;
    const { trackRow, trackRows } = mouseLayout.metrics;
    if (event.y < trackRow || event.y >= trackRow + trackRows) return undefined;
    const previous = scrollOffset;
    moveTo(scrollOffset + (event.wheelDelta < 0 ? -1 : 1));
    return { handled: true, render: previous !== scrollOffset };
  }

  return component;
}

interface PrepareReviewChromeOptions<ActionId extends string> {
  screen: ReviewScreen<ActionId>;
  searchEnabled: boolean;
  searchActive: boolean;
  copyHint: string;
  alwaysShowHardCancel: boolean;
  width: number;
  availableRows: number;
  hasOuterFrame: boolean;
  theme: MenuScreenComponentOptions<string, ActionId>["theme"];
  keybindings: MenuKeybindings;
}

interface PreparedReviewChrome {
  framed: boolean;
  documentRows: number;
  searchRows: number;
  fullHeader: string[];
  fullHint: string[];
  criticalHint: string;
}

interface AdaptiveReviewFrameOptions<ActionId extends string> {
  prepared: PreparedReviewChrome;
  allLines: readonly string[];
  searchLine?: string;
  width: number;
  maximumViewportSize?: number;
  scrollOffset: number;
  theme: MenuScreenComponentOptions<string, ActionId>["theme"];
}

interface AdaptiveReviewFrame {
  lines: string[];
  scrollOffset: number;
  maximumScroll: number;
  viewportSize: number;
  searchFrameRow?: number;
  documentStartRow: number;
  documentEndRow: number;
}

interface AdaptiveReviewChrome {
  header: string[];
  separator: boolean;
  hint: string[];
  showPosition: boolean;
  viewportSize: number;
}

function nonEmptyDocumentLines(lines: readonly string[]): readonly string[] {
  return lines.some((line) => stripVTControlCharacters(line).trim().length > 0) ? lines : [];
}

function prepareReviewChrome<ActionId extends string>(
  options: PrepareReviewChromeOptions<ActionId>,
): PreparedReviewChrome {
  const totalRows = options.hasOuterFrame ? options.availableRows : componentRows(options.availableRows);
  const framed = !options.hasOuterFrame && totalRows >= MIN_FRAMED_ROWS;
  const availableRows = framed ? totalRows - 2 : totalRows;
  const searchRows = options.searchActive ? 1 : 0;
  const documentRows = Math.max(0, availableRows - searchRows);
  const destination = options.screen.hint ?? "back";
  const confirmAction = options.screen.confirm ? safeMenuText(options.screen.confirm.label) : "";
  const fullHeader = [
    ...(options.hasOuterFrame
      ? []
      : wrapTextWithAnsi(
          options.theme.fg("accent", options.theme.bold(safeMenuText(options.screen.title))),
          options.width,
        )),
    ...(options.screen.lines ?? []).flatMap((line) =>
      wrapTextWithAnsi(options.theme.fg("muted", safeMenuText(line)), options.width),
    ),
  ].map((line) => truncateToWidth(line, options.width, ""));
  const hintText = reviewHint(
    options.keybindings,
    destination,
    confirmAction,
    options.searchEnabled,
    options.searchActive,
    options.copyHint,
    options.alwaysShowHardCancel,
  );
  const fullHint = wrapTextWithAnsi(options.theme.fg("dim", hintText), options.width).map((line) =>
    truncateToWidth(line, options.width, ""),
  );
  const criticalHint = options.theme.fg(
    "dim",
    compactReviewHint(
      options.keybindings,
      destination,
      confirmAction,
      options.width,
      options.searchEnabled,
      options.searchActive,
      options.copyHint,
      options.alwaysShowHardCancel,
    ),
  );
  return { framed, documentRows, searchRows, fullHeader, fullHint, criticalHint };
}

function resolveReviewChrome(
  prepared: PreparedReviewChrome,
  lineCount: number,
  maximumViewportSize?: number,
): AdaptiveReviewChrome {
  let chrome =
    lineCount === 0
      ? allocateEmptyReviewChrome(prepared.documentRows, prepared.fullHeader, prepared.fullHint, prepared.criticalHint)
      : allocateAdaptiveReviewChrome(
          prepared.documentRows,
          prepared.fullHeader,
          prepared.fullHint,
          prepared.criticalHint,
          false,
          maximumViewportSize,
        );
  if (prepared.documentRows >= 4 && lineCount > chrome.viewportSize) {
    chrome = allocateAdaptiveReviewChrome(
      prepared.documentRows,
      prepared.fullHeader,
      prepared.fullHint,
      prepared.criticalHint,
      true,
      maximumViewportSize,
    );
  }
  return chrome;
}

function renderAdaptiveReviewFrame<ActionId extends string>(
  options: AdaptiveReviewFrameOptions<ActionId>,
): AdaptiveReviewFrame {
  const { prepared } = options;
  const chrome = resolveReviewChrome(prepared, options.allLines.length, options.maximumViewportSize);

  const maximumScroll = Math.max(0, options.allLines.length - chrome.viewportSize);
  const scrollOffset = Math.max(0, Math.min(options.scrollOffset, maximumScroll));
  const visible = options.allLines.slice(scrollOffset, scrollOffset + chrome.viewportSize);
  const first = options.allLines.length === 0 ? 0 : scrollOffset + 1;
  const last = Math.min(options.allLines.length, scrollOffset + chrome.viewportSize);
  const position = chrome.showPosition ? [options.theme.fg("dim", `${first}-${last}/${options.allLines.length}`)] : [];
  const contentLines = [
    ...chrome.header,
    ...(options.searchLine === undefined ? [] : [options.searchLine]),
    ...(chrome.separator ? [""] : []),
    ...visible,
    ...position,
    ...chrome.hint,
  ].map((line) => truncateToWidth(line, options.width, ""));
  const lines = prepared.framed
    ? [
        renderHorizontalRule(options.width, options.theme),
        ...contentLines,
        renderHorizontalRule(options.width, options.theme),
      ]
    : contentLines;
  const frameOffset = prepared.framed ? 1 : 0;
  const searchFrameRow = options.searchLine === undefined ? undefined : frameOffset + chrome.header.length;
  const documentStartRow = frameOffset + chrome.header.length + prepared.searchRows + Number(chrome.separator);

  return {
    lines,
    scrollOffset,
    maximumScroll,
    viewportSize: chrome.viewportSize,
    searchFrameRow,
    documentStartRow,
    documentEndRow: documentStartRow + visible.length,
  };
}

function allocateEmptyReviewChrome(
  availableRows: number,
  fullHeader: readonly string[],
  fullHint: readonly string[],
  criticalHint: string,
): AdaptiveReviewChrome {
  if (availableRows <= 0) {
    return { header: [], separator: false, hint: [], showPosition: false, viewportSize: 0 };
  }
  const hint = fullHint.length > 0 && fullHint.length < availableRows ? [...fullHint] : [criticalHint];
  const header = fullHeader.slice(0, Math.max(0, availableRows - hint.length));
  return { header, separator: false, hint, showPosition: false, viewportSize: 0 };
}

function allocateAdaptiveReviewChrome(
  availableRows: number,
  fullHeader: readonly string[],
  fullHint: readonly string[],
  criticalHint: string,
  showPosition: boolean,
  maximumViewportSize?: number,
): AdaptiveReviewChrome {
  if (availableRows <= 0) {
    return { header: [], separator: false, hint: [], showPosition: false, viewportSize: 0 };
  }
  if (availableRows === 1) {
    return { header: [], separator: false, hint: [], showPosition: false, viewportSize: 1 };
  }
  const compactHeader = fullHeader.slice(0, 1);
  if (availableRows === 2) {
    return {
      header: [],
      separator: false,
      hint: [criticalHint],
      showPosition: false,
      viewportSize: 1,
    };
  }
  if (availableRows === 3) {
    return {
      header: compactHeader,
      separator: false,
      hint: [criticalHint],
      showPosition: false,
      viewportSize: Math.min(availableRows - compactHeader.length - 1, maximumViewportSize ?? availableRows),
    };
  }

  let remainingRows = availableRows - 2 - compactHeader.length - Number(showPosition);
  const reservedViewportRows = Math.min(remainingRows, Math.max(0, (maximumViewportSize ?? 1) - 1));
  remainingRows -= reservedViewportRows;
  const extraHeaderCount = Math.min(remainingRows, Math.max(0, fullHeader.length - 1));
  const header = [...compactHeader, ...fullHeader.slice(1, 1 + extraHeaderCount)];
  remainingRows -= extraHeaderCount;

  let hint = [criticalHint];
  const fullHintExtraRows = Math.max(0, fullHint.length - 1);
  if (remainingRows > 0 && fullHint.length > 0 && fullHintExtraRows <= remainingRows) {
    hint = [...fullHint];
    remainingRows -= fullHintExtraRows;
  }

  const separator = header.length > 0 && remainingRows > 0;
  if (separator) remainingRows -= 1;
  return {
    header,
    separator,
    hint,
    showPosition,
    viewportSize: Math.min(
      1 + reservedViewportRows + remainingRows,
      maximumViewportSize === undefined ? Number.POSITIVE_INFINITY : maximumViewportSize,
    ),
  };
}

function reviewHint(
  keybindings: MenuKeybindings,
  destination: "back" | "close",
  confirmAction: string,
  searchEnabled: boolean,
  searchActive: boolean,
  copyHint: string,
  alwaysShowHardCancel: boolean,
) {
  if (searchActive) {
    const next = reviewBindingText(keybindings, "tui.altScreen.searchNext");
    const previous = reviewBindingText(keybindings, "tui.altScreen.searchPrevious");
    const close = reviewBindingText(keybindings, "tui.altScreen.searchClose");
    return [
      ...(next ? [`${next} next`] : []),
      ...(previous ? [`${previous} previous`] : []),
      ...(close ? [`${close} close search`] : []),
      "ctrl+c close",
    ].join(" · ");
  }
  const base = menuHint(keybindings, destination, confirmAction);
  const search = searchEnabled ? DOCUMENT_SEARCH_ACTIVATE_KEY : "";
  return [
    base,
    ...(destination === "close" && alwaysShowHardCancel ? ["ctrl+c close"] : []),
    ...(search ? [`${search} search`] : []),
    copyHint,
  ]
    .filter(Boolean)
    .join(" · ");
}

function compactReviewHint(
  keybindings: MenuKeybindings,
  destination: "back" | "close",
  confirmAction: string,
  width: number,
  searchEnabled: boolean,
  searchActive: boolean,
  copyHint: string,
  alwaysShowHardCancel: boolean,
) {
  if (searchActive) {
    const close = reviewBindingText(keybindings, "tui.altScreen.searchClose");
    const next = reviewBindingText(keybindings, "tui.altScreen.searchNext");
    return fitCompactHintSegments(
      [...(close ? [`${close} close search`] : []), ...(next ? [`${next} next`] : []), "ctrl+c close"],
      width,
    );
  }
  const confirm = reviewBindingText(keybindings, "tui.select.confirm");
  const cancel = reviewBindingText(keybindings, "tui.select.cancel", "ctrl+c");
  const up = reviewBindingText(keybindings, "tui.select.up");
  const down = reviewBindingText(keybindings, "tui.select.down");
  const search = searchEnabled ? DOCUMENT_SEARCH_ACTIVATE_KEY : "";
  return fitCompactHintSegments(
    [
      ...(cancel ? [`${cancel} ${destination}`] : []),
      ...(destination === "back" || !cancel || alwaysShowHardCancel ? ["ctrl+c close"] : []),
      ...(confirm && confirmAction ? [`${confirm} ${confirmAction}`] : []),
      ...(up || down ? [`${[up, down].filter(Boolean).join("/")} navigate`] : []),
      ...(search ? [`${search} search`] : []),
      ...(copyHint ? [copyHint] : []),
    ],
    width,
  );
}

function keepRowVisible(offset: number, row: number, viewportRows: number) {
  if (row < offset) return row;
  if (row >= offset + viewportRows) return row - viewportRows + 1;
  return offset;
}

function reviewBindingText(
  keybindings: MenuKeybindings,
  binding: Parameters<MenuKeybindings["getKeys"]>[0],
  excluded?: string,
) {
  return keybindings
    .getKeys(binding)
    .filter((key) => key !== excluded)
    .map((key) => {
      if (key === "up") return "↑";
      if (key === "down") return "↓";
      if (key === "escape") return "esc";
      return safeMenuText(key);
    })
    .filter(Boolean)
    .join("/");
}

export function reviewDialogPages<ActionId extends string>(screen: ReviewScreen<ActionId>): string[][] {
  return documentDialogPages(screen.content, RPC_DOCUMENT_LINE_WIDTH, reviewDialogPageSize(screen));
}

function reviewViewportSize<ActionId extends string>(screen: ReviewScreen<ActionId>) {
  return typeof screen.viewportSize === "number" ? screen.viewportSize : DEFAULT_REVIEW_VIEWPORT_SIZE;
}

function reviewDialogPageSize<ActionId extends string>(screen: ReviewScreen<ActionId>) {
  return typeof screen.viewportSize === "number"
    ? Math.min(screen.viewportSize, RPC_DOCUMENT_PAGE_SIZE)
    : RPC_DOCUMENT_PAGE_SIZE;
}
