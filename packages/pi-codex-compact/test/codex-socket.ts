import { onTestFinished, vi } from "vitest";
import type { JsonObject } from "../src/protocol.js";

class TestSocket extends EventTarget {
  readyState = 1;
  readonly headers: Headers;

  constructor(
    readonly url: string,
    options: { headers: Record<string, string> },
  ) {
    super();
    this.headers = new Headers(options.headers);
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }

  reply(...events: unknown[]) {
    for (const event of events) this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
  }

  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event("close"));
  }
}

export type SocketRequest = { socket: TestSocket; body: JsonObject & { input: JsonObject[] } };

export function interceptCodexSockets(onSend?: (request: SocketRequest) => void) {
  const requests: SocketRequest[] = [];
  const first = Promise.withResolvers<SocketRequest>();
  const http = vi.fn(async () => {
    throw new Error("Unexpected HTTP request in socket test");
  });
  vi.stubGlobal("fetch", http);
  vi.stubGlobal(
    "WebSocket",
    class extends TestSocket {
      send(data: string) {
        const request = { socket: this, body: JSON.parse(data) };
        requests.push(request);
        queueMicrotask(() => {
          first.resolve(request);
          onSend?.(request);
        });
      }
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return { requests, first: first.promise, http };
}
