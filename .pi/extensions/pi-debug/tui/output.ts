import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, truncateHead } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { inspectionSchema } from "./inspect.js";
import { diffSchema, stylesSchema } from "./observe.js";
import { replaySchema } from "./replay.js";

const screenSchema = Type.Object({
  kind: Type.Literal("screen"),
  cols: Type.Integer({ minimum: 1 }),
  rows: Type.Integer({ minimum: 1 }),
  status: Type.String(),
  tuiMode: Type.Union([Type.Literal("fullscreen"), Type.Literal("regular")]),
  pendingReplies: Type.Integer({ minimum: 0 }),
  cursor: Type.Union([
    Type.Object({ col: Type.Integer({ minimum: 1 }), row: Type.Integer({ minimum: 1 }) }),
    Type.Null(),
  ]),
  text: Type.String(),
  truncated: Type.Boolean(),
});

export const outputSchema = Type.Union([
  screenSchema,
  inspectionSchema,
  diffSchema,
  stylesSchema,
  replaySchema,
  Type.Object({ kind: Type.Literal("log"), events: Type.Array(Type.String(), { maxItems: 20 }) }),
  Type.Object({ kind: Type.Literal("stopped") }),
  Type.Object({ kind: Type.Literal("exited") }),
]);

type Output = Static<typeof outputSchema>;
export type Snapshot = Omit<Static<typeof screenSchema>, "truncated"> & { header: string };
export type Reply = Snapshot | Exclude<Output, { kind: "screen" }> | { kind: "error"; text: string };

const notice = "\n[Truncated. Resize to a smaller screen.]";

function success(text: string, structuredContent: Output) {
  return { content: [{ type: "text" as const, text }], details: undefined, structuredContent };
}

function screenResult({ header, ...screen }: Snapshot) {
  const envelope = JSON.stringify({ ...screen, text: "", truncated: false });
  let bytes = Math.max(Buffer.byteLength(envelope), Buffer.byteLength(`${header}\n${notice}`));
  const lines = screen.text.split("\n");
  for (const [index, line] of lines.entries()) {
    // The two JSON quotes count the escaped newline between rows.
    bytes += Buffer.byteLength(JSON.stringify(line)) - (index === 0 ? 2 : 0);
    if (bytes > DEFAULT_MAX_BYTES || index >= DEFAULT_MAX_LINES - 2) {
      const text = lines.slice(0, index).join("\n");
      return success(`${header}\n${text}${notice}`, { ...screen, text, truncated: true });
    }
  }
  return success(`${header}\n${screen.text}`, { ...screen, truncated: false });
}

export function toolResult(reply: Reply) {
  switch (reply.kind) {
    case "screen":
      return screenResult(reply);
    case "inspect":
    case "diff":
    case "styles":
    case "replay":
      return success(JSON.stringify(reply), reply);
    case "log":
      return success(reply.events.join("\n") || "No debug events yet.", reply);
    case "stopped":
      return success("Pi stopped.", reply);
    case "exited":
      return success("Pi exited (0).", reply);
    case "error": {
      const output = truncateHead(reply.text, {
        maxBytes: DEFAULT_MAX_BYTES - notice.length,
        maxLines: DEFAULT_MAX_LINES - 1,
      });
      const text = output.content + (output.truncated ? notice : "");
      return { content: [{ type: "text" as const, text }], details: undefined, isError: true };
    }
  }
}
