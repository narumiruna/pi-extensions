import { TextDecoder } from "node:util";
import { MAX_FRAME_BYTES } from "./data.js";

export interface JsonLineDecoderOptions {
  onValue(value: unknown): void;
  onError(error: Error): void;
  maxBytes?: number;
}

export class JsonLineDecoder {
  private buffer = Buffer.alloc(0);
  private discarding = false;
  private readonly maxBytes: number;

  constructor(private readonly options: JsonLineDecoderOptions) {
    this.maxBytes = options.maxBytes ?? MAX_FRAME_BYTES;
  }

  push(chunk: Buffer | Uint8Array): void {
    let incoming = Buffer.from(chunk);
    if (this.discarding) {
      const newline = incoming.indexOf(0x0a);
      if (newline < 0) return;
      incoming = incoming.subarray(newline + 1);
      this.discarding = false;
    }
    if (incoming.length === 0) return;
    this.buffer = Buffer.concat([this.buffer, incoming]);
    while (true) {
      const newline = this.buffer.indexOf(0x0a);
      if (newline < 0) break;
      const line = this.buffer.subarray(0, newline);
      this.buffer = this.buffer.subarray(newline + 1);
      if (line.length > this.maxBytes) {
        this.options.onError(new Error("Pi Fleet JSONL record is too large"));
        continue;
      }
      this.decodeLine(line);
    }
    if (this.buffer.length > this.maxBytes) {
      this.buffer = Buffer.alloc(0);
      this.discarding = true;
      this.options.onError(new Error("Pi Fleet JSONL record is too large"));
    }
  }

  finish(): void {
    if (this.discarding) {
      this.discarding = false;
      return;
    }
    if (this.buffer.length === 0) return;
    const line = this.buffer;
    this.buffer = Buffer.alloc(0);
    this.decodeLine(line);
  }

  private decodeLine(value: Buffer): void {
    const line = value.at(-1) === 0x0d ? value.subarray(0, -1) : value;
    if (line.length === 0) return;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(line);
    } catch {
      this.options.onError(new Error("Pi Fleet JSONL record contains invalid UTF-8"));
      return;
    }
    try {
      this.options.onValue(JSON.parse(text));
    } catch {
      this.options.onError(new Error("Pi Fleet JSONL record is malformed JSON"));
    }
  }
}
