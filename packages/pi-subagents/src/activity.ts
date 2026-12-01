export type ActivityRow =
  | { kind: "text"; id: number; text: string; truncated?: boolean }
  | {
      kind: "tool";
      id: number;
      name: string;
      state: "running" | "completed" | "failed" | "interrupted";
      args?: string;
      result?: string;
      truncated?: boolean;
    };

export type ActivitySnapshot = { rows: readonly ActivityRow[]; runningTools: readonly string[] };

const MAX_ROWS = 10;
const MAX_TEXT = 4_096;
const MAX_ARGS = 1_024;
const MAX_NAME = 128;
const MAX_TOOL_ID = 512;
const MAX_RUNNING_TOOLS = 64;
const MAX_IGNORED_TOOL_IDS = 128;
const MAX_STREAMED_TEXT_BLOCKS = 32;

type TextRow = Extract<ActivityRow, { kind: "text" }>;
type ToolRow = Extract<ActivityRow, { kind: "tool" }>;
type BoundedText = { text: string; truncated: boolean };
type StoredTool = {
  kind: "tool";
  id: number;
  name: BoundedText;
  state: ToolRow["state"];
  args?: BoundedText;
  result?: BoundedText;
};
type StoredRow = TextRow | StoredTool;
type AssistantStream = {
  rowId?: number;
  evicted?: boolean;
  skippedBlocks?: boolean;
  blocks: Map<number, BoundedText & { ended: boolean }>;
};

const EMPTY_TEXT: BoundedText = { text: "", truncated: false };

export class SubagentActivity {
  private readonly rows: StoredRow[] = [];
  private readonly running = new Map<string, Pick<StoredTool, "id" | "name">>();
  private readonly ignoredToolIds = new Set<string>();
  private assistant: AssistantStream | undefined = { blocks: new Map() };
  private nextId = 1;
  private finished = false;

  apply(event: unknown): boolean {
    if (this.finished || !isRecord(event)) return false;
    switch (event.type) {
      case "turn_start":
        this.assistant = { blocks: new Map() };
        return false;
      case "message_start":
        if (isRecord(event.message) && event.message.role === "assistant") this.assistant = { blocks: new Map() };
        return false;
      case "message_update":
        if (event.message !== undefined && (!isRecord(event.message) || event.message.role !== "assistant")) {
          return false;
        }
        return this.updateAssistant(event.assistantMessageEvent);
      case "message_end":
        return this.endAssistant(event.message);
      case "tool_execution_start":
      case "tool_execution_update":
      case "tool_execution_end":
        return this.applyTool(event, event.type);
      default:
        return false;
    }
  }

  finish(): void {
    this.finished = true;
    for (const row of this.rows) {
      if (row.kind === "tool" && row.state === "running") row.state = "interrupted";
    }
    this.assistant = undefined;
    this.running.clear();
    this.ignoredToolIds.clear();
  }

  snapshot(): ActivitySnapshot {
    return {
      rows: this.rows.map((row) => (row.kind === "text" ? { ...row } : toolSnapshot(row))),
      runningTools: Array.from(this.running.values(), ({ name }) => name.text),
    };
  }

  private updateAssistant(event: unknown): boolean {
    const stream = this.assistant;
    if (!stream || stream.evicted || !isRecord(event)) return false;
    const ended = event.type === "text_end";
    if (!ended && event.type !== "text_delta") return false;
    const index = event.contentIndex;
    const text = ended ? event.content : event.delta;
    if (typeof index !== "number" || !Number.isSafeInteger(index) || index < 0 || typeof text !== "string") {
      return false;
    }
    const previous = stream.blocks.get(index);
    if (previous?.ended || (!ended && (!text || previous?.truncated))) return false;
    if (!previous && stream.blocks.size === MAX_STREAMED_TEXT_BLOCKS) {
      if (!text || stream.skippedBlocks) return false;
      stream.skippedBlocks = true;
    } else {
      const block = ended ? bound(text, MAX_TEXT) : appendText(previous ?? EMPTY_TEXT, text);
      stream.blocks.set(index, { ...block, ended });
    }
    let visible = EMPTY_TEXT;
    for (const [, block] of Array.from(stream.blocks).sort(([a], [b]) => a - b)) {
      visible = appendBlock(visible, block);
      if (visible.truncated) break;
    }
    return this.publishAssistant(stream, {
      text: visible.text,
      truncated: visible.truncated || !!stream.skippedBlocks,
    });
  }

  private endAssistant(message: unknown): boolean {
    const stream = this.assistant;
    if (
      !stream ||
      !isRecord(message) ||
      message.role !== "assistant" ||
      !Array.isArray(message.content) ||
      !message.content.every(isMessageBlock)
    ) {
      return false;
    }
    this.assistant = undefined;
    return !stream.evicted && this.publishAssistant(stream, visibleText(message.content));
  }

  private publishAssistant(stream: AssistantStream, value: BoundedText): boolean {
    const index = this.rows.findIndex((row) => row.id === stream.rowId);
    if (!value.text.trim()) {
      if (index < 0) return false;
      this.rows.splice(index, 1);
      return true;
    }
    const truncated = value.truncated || undefined;
    const row = this.rows[index];
    if (row?.kind === "text") {
      if (row.text === value.text && row.truncated === truncated) return false;
      row.text = value.text;
      if (truncated) row.truncated = true;
      else delete row.truncated;
      return true;
    }
    stream.rowId ??= this.nextId++;
    return this.addRow({ kind: "text", id: stream.rowId, text: value.text, ...(truncated ? { truncated } : {}) });
  }

  private applyTool(
    event: Record<string, unknown>,
    type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end",
  ): boolean {
    const callId = event.toolCallId;
    if (typeof callId !== "string" || !callId || callId.length > MAX_TOOL_ID || this.ignoredToolIds.has(callId)) {
      return false;
    }
    const active = this.running.get(callId);
    const ending = type === "tool_execution_end";
    const updating = type === "tool_execution_update";
    if (ending && typeof event.isError !== "boolean") return false;
    const name = active?.name ?? toolName(event.toolName);
    if (!name) return false;
    const row = active && this.rows.find((candidate) => candidate.id === active.id);
    if (active && !row && !ending) return false;
    if (ending) {
      this.running.delete(callId);
      this.ignoreFurtherToolEvents(callId);
      if (active && !row) return true;
    }
    const result = toolContent(ending ? event.result : updating ? event.partialResult : undefined);
    if (updating && !result) return false;
    const nextResult = result?.text ? result : undefined;
    if (row?.kind === "tool") {
      const previousResult = row.result?.text;
      const wasTruncated = toolTruncated(row);
      const args = !ending && !row.args ? toolArgs(event.args) : undefined;
      if (args) row.args = args;
      if (ending || updating) row.result = nextResult;
      if (ending) row.state = event.isError ? "failed" : "completed";
      return ending || args !== undefined || row.result?.text !== previousResult || toolTruncated(row) !== wasTruncated;
    }
    const id = this.nextId++;
    const args = ending ? undefined : toolArgs(event.args);
    if (!ending) {
      if (this.running.size === MAX_RUNNING_TOOLS) {
        const oldest = this.running.keys().next().value;
        if (oldest !== undefined) {
          this.running.delete(oldest);
          this.ignoreFurtherToolEvents(oldest);
        }
      }
      this.running.set(copyText(callId), { id, name });
    }
    return this.addRow({
      kind: "tool",
      id,
      name,
      state: ending ? (event.isError ? "failed" : "completed") : "running",
      args,
      result: nextResult,
    });
  }

  private ignoreFurtherToolEvents(callId: string): void {
    this.ignoredToolIds.add(copyText(callId));
    if (this.ignoredToolIds.size > MAX_IGNORED_TOOL_IDS) {
      const oldest = this.ignoredToolIds.values().next().value;
      if (oldest !== undefined) this.ignoredToolIds.delete(oldest);
    }
  }

  private addRow(row: StoredRow): boolean {
    this.rows.push(row);
    this.rows.sort((a, b) => a.id - b.id);
    const evicted = this.rows.length > MAX_ROWS ? this.rows.shift() : undefined;
    const stream = this.assistant;
    if (evicted && stream && evicted.id === stream.rowId) {
      stream.evicted = true;
      stream.blocks.clear();
    }
    return evicted !== row;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMessageBlock(value: unknown): boolean {
  return isRecord(value) && typeof value.type === "string" && (value.type !== "text" || typeof value.text === "string");
}

function copyText(value: string): string {
  return Buffer.from(value, "utf16le").toString("utf16le");
}

function bound(value: string, limit: number): BoundedText {
  let end = Math.min(value.length, limit);
  if (end < value.length) {
    const last = value.charCodeAt(end - 1);
    const next = value.charCodeAt(end);
    if (last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) end--;
  }
  return { text: copyText(value.slice(0, end)), truncated: end < value.length };
}

function appendText(previous: BoundedText, text: string): BoundedText {
  if (previous.truncated || !text) return previous;
  return bound(previous.text + text.slice(0, MAX_TEXT - previous.text.length + 1), MAX_TEXT);
}

function appendBlock(previous: BoundedText, block: BoundedText): BoundedText {
  const prefix = previous.text && block.text ? appendText(previous, "\n") : previous;
  const next = appendText(prefix, block.text);
  return block.truncated ? { text: next.text, truncated: true } : next;
}

function visibleText(content: readonly unknown[]): BoundedText {
  let visible = EMPTY_TEXT;
  for (const part of content) {
    if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string") continue;
    visible = appendBlock(visible, { text: part.text, truncated: false });
    if (visible.truncated) break;
  }
  return visible;
}

function toolName(value: unknown): BoundedText | undefined {
  return typeof value === "string" && value.length > 0 ? bound(value, MAX_NAME) : undefined;
}

function toolArgs(value: unknown): BoundedText | undefined {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? undefined : bound(json, MAX_ARGS);
  } catch {
    return undefined;
  }
}

function toolContent(value: unknown): BoundedText | undefined {
  return isRecord(value) && Array.isArray(value.content) ? visibleText(value.content) : undefined;
}

function toolTruncated(row: StoredTool): boolean {
  return row.name.truncated || row.args?.truncated === true || row.result?.truncated === true;
}

function toolSnapshot(row: StoredTool): ToolRow {
  return {
    kind: "tool",
    id: row.id,
    name: row.name.text,
    state: row.state,
    ...(row.args ? { args: row.args.text } : {}),
    ...(row.result ? { result: row.result.text } : {}),
    ...(toolTruncated(row) ? { truncated: true } : {}),
  };
}
