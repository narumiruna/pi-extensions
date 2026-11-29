import type { ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, stripTerminalSequences, truncateToWidth } from "@earendil-works/pi-tui";
import { HorizontalRule, renderBoundedFrameLayout, runCustomInteraction } from "@narumitw/pi-tui-kit";
import { sanitizeTerminalDocument } from "@narumitw/pi-tui-kit/terminal-document";
import type { ActivityRow } from "./activity.js";
import { type ActivityCardSnapshot, recentActivityRows, renderActivityRow } from "./activity-card.js";

export interface ActivityMenuOptions {
  jobId: string;
  signal: AbortSignal;
  isCurrent: () => boolean;
  getSnapshot: () => ActivityCardSnapshot | undefined;
  isRowExpanded: (id: number) => boolean;
  toggleRow: (id: number) => void;
  subscribe: (listener: () => void) => () => void;
}

export type ActivityMenuCloseReason = "back" | "close" | "stale";

export async function showActivityMenu(
  ctx: ExtensionCommandContext,
  options: ActivityMenuOptions,
): Promise<ActivityMenuCloseReason> {
  if (ctx.mode !== "tui" || !ctx.hasUI) return "back";
  const getSnapshot = () => {
    if (options.signal.aborted || !options.isCurrent()) return;
    const snapshot = options.getSnapshot();
    if (snapshot?.jobId === options.jobId) return snapshot;
  };
  if (!getSnapshot()) return "stale";
  const result = await runCustomInteraction<ActivityMenuCloseReason>(ctx, {
    signal: options.signal,
    isCurrent: options.isCurrent,
    onError: () => undefined,
    create({ tui, theme, keybindings, signal, complete }) {
      const rule = new HorizontalRule({ ruleStyle: (line) => theme.fg("border", line) });
      let selectedId: number | undefined;
      let selectedIndex = 0;
      let detailOffset = 0;
      let detailPageEnd = 0;
      let detailRows = 0;
      let shownHeadings = 0;
      let disposed = false;
      const snapshot = () => (disposed || signal.aborted ? undefined : getSnapshot());
      const select = (rows: readonly ActivityRow[], index: number) => {
        selectedIndex = Math.max(0, Math.min(index, rows.length - 1));
        const id = rows[selectedIndex]?.id;
        if (id === selectedId) return;
        selectedId = id;
        detailOffset = 0;
        detailPageEnd = 0;
        detailRows = 0;
      };
      const preserveSelection = (rows: readonly ActivityRow[]) => {
        const index = rows.findIndex((row) => row.id === selectedId);
        select(rows, index < 0 ? selectedIndex : index);
      };
      const unsubscribe = options.subscribe(() => {
        if (disposed || signal.aborted) return;
        if (!snapshot()) complete("stale");
        else tui.requestRender();
      });
      return {
        capturesViewportInput: true,
        render(width) {
          const current = snapshot();
          if (!current) {
            if (!disposed && !signal.aborted) complete("stale");
            return [];
          }
          const rows = recentActivityRows(current);
          preserveSelection(rows);
          const terminalRows = Number.isFinite(tui.terminal.rows) ? Math.floor(tui.terminal.rows) : 24;
          const maxRows = Math.max(1, terminalRows - 3);
          const content: string[] = [];
          const headingIndexes = new Set<number>();
          const detailIndexes = new Map<number, number>();
          let focusedRow: number | undefined;
          detailRows = 0;
          for (const row of rows) {
            const selected = row.id === selectedId;
            const { heading, detail } = renderActivityRow(row, theme, width, options.isRowExpanded(row.id), selected);
            const headingIndex = content.length;
            content.push(heading);
            headingIndexes.add(headingIndex);
            if (selected) {
              focusedRow = headingIndex;
              detailRows = detail.length;
              detailOffset = Math.min(detailOffset, Math.max(0, detailRows - 1));
              for (const [index, line] of detail.slice(detailOffset, detailOffset + maxRows).entries()) {
                detailIndexes.set(content.length, detailOffset + index + 1);
                content.push(line);
              }
            } else {
              content.push(...detail.slice(0, maxRows));
            }
          }
          const jobId = sanitizeTerminalDocument(current.jobId).replace(/\s+/gu, " ").trim();
          const context = theme.fg("muted", jobId ? `${jobId} · ${current.state}` : current.state);
          const title = `${theme.fg("accent", theme.bold("Activity"))}${theme.fg("muted", " · ")}${context}`;
          const empty = theme.fg("muted", truncateToWidth("No activity yet.", width));
          if (rows.length === 0 && maxRows < 5) {
            shownHeadings = 0;
            return maxRows === 1 ? [empty] : [truncateToWidth(title, width, ""), empty];
          }
          const detailBudget = maxRows >= 5 ? maxRows - 4 : maxRows - 1;
          const detailPriority = [...detailIndexes.keys()]
            .filter((index) => stripTerminalSequences(content[index] ?? "").trim())
            .slice(0, detailBudget);
          const { lines, contentRows } = renderBoundedFrameLayout({
            width,
            maxRows,
            rule: rule.render(width)[0] ?? "",
            title: [title],
            context: rows.length === 0 ? [empty] : [],
            content,
            focusedRow,
            priorityRows: focusedRow === undefined ? [] : [focusedRow, ...detailPriority],
          });
          detailPageEnd = detailOffset;
          shownHeadings = 0;
          for (const { contentIndex } of contentRows) {
            detailPageEnd = Math.max(detailPageEnd, detailIndexes.get(contentIndex) ?? 0);
            if (headingIndexes.has(contentIndex)) shownHeadings++;
          }
          if (maxRows > 1 && detailPageEnd === detailOffset && detailPriority.length === 0) {
            detailPageEnd = Math.min(detailRows, detailOffset + maxRows);
          }
          return lines;
        },
        invalidate() {
          rule.invalidate();
        },
        handleInput(data) {
          if (disposed || signal.aborted) return;
          const current = snapshot();
          if (!current) return complete("stale");
          if (matchesKey(data, Key.ctrl("c"))) return complete("close");
          if (keybindings.matches(data, "tui.select.cancel")) return complete("back");
          const rows = recentActivityRows(current);
          const previousId = selectedId;
          preserveSelection(rows);
          if (keybindings.matches(data, "tui.select.up")) select(rows, selectedIndex - 1);
          else if (keybindings.matches(data, "tui.select.down")) select(rows, selectedIndex + 1);
          else if (keybindings.matches(data, "tui.select.pageUp")) {
            if (detailOffset > 0) detailOffset = Math.max(0, detailOffset - Math.max(1, detailPageEnd - detailOffset));
            else select(rows, selectedIndex - Math.max(1, shownHeadings));
          } else if (keybindings.matches(data, "tui.select.pageDown")) {
            if (detailPageEnd > detailOffset && detailPageEnd < detailRows) detailOffset = detailPageEnd;
            else select(rows, selectedIndex + Math.max(1, shownHeadings));
          } else if (keybindings.matches(data, "tui.select.confirm")) {
            if (selectedId !== undefined && selectedId === previousId) options.toggleRow(selectedId);
            detailOffset = 0;
          } else return;
          if (!disposed && !signal.aborted) tui.requestRender();
        },
        dispose() {
          disposed = true;
          unsubscribe();
        },
      };
    },
  });
  if (options.signal.aborted || !options.isCurrent()) return "stale";
  if (result.kind === "error") throw result.error;
  if (result.kind !== "completed") return "stale";
  return result.value;
}
