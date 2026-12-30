import { isDeepStrictEqual } from "node:util";
import { DEFAULT_MAX_BYTES } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { type Static, Type } from "typebox";
import type { Snapshot } from "./output.js";

const timeoutMs = 3000;
const positive = Type.Integer({ minimum: 1 });
const position = Type.Object({ col: positive, row: positive }, { additionalProperties: false });
const needle = Type.String({ minLength: 1, maxLength: 256 });

export const waitForSchema = Type.Union(
  [
    Type.String({ maxLength: 256 }),
    Type.Object(
      {
        contains: Type.Optional(needle),
        absent: Type.Optional(needle),
        cursor: Type.Optional(Type.Union([position, Type.Literal("hidden")])),
        status: Type.Optional(needle),
        tuiMode: Type.Optional(Type.Union([Type.Literal("regular"), Type.Literal("fullscreen")])),
        pendingReplies: Type.Optional(Type.Integer({ minimum: 0 })),
        stableMs: Type.Optional(Type.Integer({ minimum: 1, exclusiveMaximum: timeoutMs })),
      },
      { minProperties: 1, additionalProperties: false },
    ),
  ],
  {
    description:
      "Wait up to 3 seconds. A string searches the header and screen. Object conditions must all match; contains and absent search only the screen. stableMs requires an unchanged rendered frame.",
  },
);

type Condition = Static<typeof waitForSchema>;
type Frame = { screen: Snapshot; lines: string[] };

function matches(screen: Snapshot, condition: Condition) {
  if (typeof condition === "string") return `${screen.header}\n${screen.text}`.includes(condition);
  const { contains, absent, cursor, status, tuiMode, pendingReplies } = condition;
  return (
    (contains === undefined || screen.text.includes(contains)) &&
    (absent === undefined || !screen.text.includes(absent)) &&
    (cursor === undefined || isDeepStrictEqual(screen.cursor, cursor === "hidden" ? null : cursor)) &&
    (status === undefined || screen.status === status) &&
    (tuiMode === undefined || screen.tuiMode === tuiMode) &&
    (pendingReplies === undefined || screen.pendingReplies === pendingReplies)
  );
}

export async function waitForScreen(
  capture: () => Frame,
  condition: Condition | undefined,
): Promise<Frame | { kind: "error"; text: string }> {
  const deadline = performance.now() + timeoutMs;
  const stableMs = typeof condition === "object" ? condition.stableMs : undefined;
  let previous: Frame | undefined;
  let stableAt = deadline;
  while (true) {
    const frame = capture();
    if (condition === undefined || process.connected === false) return frame;
    const now = performance.now();
    if (matches(frame.screen, condition)) {
      if (!stableMs) return frame;
      // Compare the raw lines too: color-only changes restart the stability interval.
      if (!isDeepStrictEqual(previous, frame)) stableAt = now + stableMs;
      if (now >= stableAt && stableAt <= deadline) return frame;
      previous = frame;
    } else {
      previous = undefined;
    }
    if (now >= deadline) {
      const target = typeof condition === "string" ? "screen text" : "screen conditions";
      const { header, text } = frame.screen;
      return { kind: "error", text: `Timed out waiting for ${target}.\n${plainText(header)}\n${plainText(text)}` };
    }
    const wakeAt = previous ? Math.min(stableAt, deadline) : deadline;
    await new Promise((resolve) => setTimeout(resolve, Math.min(40, wakeAt - now)));
  }
}

// Drop string controls (including OSC links and APC cursor markers) before looking for SGR inside CSI.
// biome-ignore lint/suspicious/noControlCharactersInRegex: Match both 7-bit and 8-bit terminal control strings.
const controlStrings = /(?:\x1b[\]PX^_]|[\x90\x98\x9d-\x9f]).*?(?:\x1b\\|[\x07\x9c]|$)/gs;
// The end-of-line alternative flushes the last span in a style run.
// biome-ignore lint/suspicious/noControlCharactersInRegex: Match CSI parameters, intermediates and final byte.
const escapes = /(?:\x1b\[|\x9b)([0-?]*)([ -/]*[@-~])|\x1b[ -/]*[0-~]|$/gu;

function plainText(text: string) {
  return text
    .replaceAll(controlStrings, "")
    .replaceAll(escapes, "")
    .replace(/(?!\n)[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/gu, "");
}

// Compact JSON is a single line. Charge the envelope once, then each whole entry and its comma.
// Switching truncated from false to true only shortens the envelope.
function limitedAppender<T>(result: { truncated: boolean }, entries: T[]) {
  let bytes = Buffer.byteLength(JSON.stringify(result));
  return (entry: T) => {
    bytes += Buffer.byteLength(JSON.stringify(entry)) + (entries.length ? 1 : 0);
    if (bytes > DEFAULT_MAX_BYTES) {
      result.truncated = true;
      return false;
    }
    entries.push(entry);
    return true;
  };
}

const size = Type.Object({ cols: positive, rows: positive });
const cursor = Type.Union([position, Type.Null()]);
const rowText = Type.Union([Type.String(), Type.Null()]);

export const diffSchema = Type.Object({
  kind: Type.Literal("diff"),
  dimensions: Type.Union([Type.Object({ before: size, after: size }), Type.Null()]),
  cursor: Type.Union([Type.Object({ before: cursor, after: cursor }), Type.Null()]),
  changes: Type.Array(Type.Object({ row: positive, before: rowText, after: rowText })),
  truncated: Type.Boolean(),
});

export function diffScreens(before: Snapshot, after: Snapshot) {
  const resized = before.cols !== after.cols || before.rows !== after.rows;
  const result: Static<typeof diffSchema> = {
    kind: "diff",
    dimensions: resized
      ? { before: { cols: before.cols, rows: before.rows }, after: { cols: after.cols, rows: after.rows } }
      : null,
    cursor: isDeepStrictEqual(before.cursor, after.cursor) ? null : { before: before.cursor, after: after.cursor },
    changes: [],
    truncated: false,
  };
  const append = limitedAppender(result, result.changes);
  const oldRows = plainText(before.text).split("\n");
  const newRows = plainText(after.text).split("\n");
  // Compare fixed terminal coordinates. null means the row did not exist, not an empty row.
  for (let i = 0; i < Math.max(oldRows.length, newRows.length); i++) {
    if (oldRows[i] === newRows[i]) continue;
    // Avoid building an escaped JSON string when the unescaped row alone exceeds the budget.
    if ((oldRows[i]?.length ?? 0) + (newRows[i]?.length ?? 0) > DEFAULT_MAX_BYTES) {
      result.truncated = true;
      break;
    }
    if (!append({ row: i + 1, before: oldRows[i] ?? null, after: newRows[i] ?? null })) break;
  }
  return result;
}

const color = Type.Union([
  Type.Integer({ minimum: 0, maximum: 255 }),
  Type.String({ pattern: "^#[0-9a-f]{6}$" }),
  Type.Null(),
]);

export const stylesSchema = Type.Object({
  kind: Type.Literal("styles"),
  runs: Type.Array(
    Type.Object({
      row: positive,
      startCol: positive,
      endCol: positive,
      foreground: color,
      background: color,
      bold: Type.Boolean(),
      italic: Type.Boolean(),
      inverse: Type.Boolean(),
    }),
  ),
  truncated: Type.Boolean(),
});

type Run = Static<typeof stylesSchema>["runs"][number];
type Style = Omit<Run, "row" | "startCol" | "endCol">;
const defaults: Style = { foreground: null, background: null, bold: false, italic: false, inverse: false };

function applySgr(style: Style, parameters: string) {
  const parts = parameters.split(";");
  for (let i = 0; i < parts.length; i++) {
    const [code, ...sub] = parts[i].split(":").map(Number);
    if (code === 0) Object.assign(style, defaults);
    else if (code === 1 || code === 21 || code === 22) style.bold = code === 1;
    else if (code === 3 || code === 23) style.italic = code === 3;
    else if (code === 7 || code === 27) style.inverse = code === 7;
    else if (code === 39) style.foreground = null;
    else if (code === 49) style.background = null;
    else if (code >= 30 && code <= 37) style.foreground = code - 30;
    else if (code >= 40 && code <= 47) style.background = code - 40;
    else if (code >= 90 && code <= 97) style.foreground = code - 90 + 8;
    else if (code >= 100 && code <= 107) style.background = code - 100 + 8;
    else if (code === 38 || code === 48 || code === 58) {
      // Consume entire colors, including unsupported underline colors, never as independent attributes.
      const mode = sub.length ? sub[0] : Number(parts[++i]);
      const count = mode === 2 ? 3 : mode === 5 ? 1 : 0;
      if (!count) continue;
      const values = sub.length ? sub.slice(1) : parts.slice(i + 1, i + 1 + count).map(Number);
      if (!sub.length) i += count;
      if (mode === 2 && values.length === 4) values.shift(); // Optional color space in 38:2::r:g:b.
      if (code === 58 || values.length !== count || !values.every((v) => v >= 0 && v <= 255)) continue;
      style[code === 38 ? "foreground" : "background"] =
        mode === 5 ? values[0] : `#${values.map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    }
  }
}

function sameStyle(a: Style, b: Style) {
  return (
    a.foreground === b.foreground &&
    a.background === b.background &&
    a.bold === b.bold &&
    a.italic === b.italic &&
    a.inverse === b.inverse
  );
}

function* rowRuns(raw: string, row: number, cols: number) {
  const line = raw.replaceAll(controlStrings, "");
  const style = { ...defaults };
  let run: Run | undefined;
  let offset = 0;
  let col = 1;
  for (const match of line.matchAll(escapes)) {
    const width = visibleWidth(line.slice(offset, match.index));
    if (width) {
      const endCol = Math.min(cols, col + width - 1);
      if (run && sameStyle(run, style)) run.endCol = endCol;
      else {
        if (run) yield run;
        run = { row, startCol: col, endCol, ...style };
      }
      if (endCol === cols) break;
      col = endCol + 1;
    }
    if (match[2] === "m" && /^[\d;:]*$/.test(match[1])) applySgr(style, match[1]);
    offset = match.index + match[0].length;
  }
  if (run) yield run;
}

export function screenStyles(lines: string[], cols: number) {
  const result: Static<typeof stylesSchema> = { kind: "styles", runs: [], truncated: false };
  const append = limitedAppender(result, result.runs);
  for (const [index, line] of lines.entries()) {
    for (const run of rowRuns(line, index + 1, cols)) {
      if (!append(run)) return result;
    }
  }
  return result;
}
