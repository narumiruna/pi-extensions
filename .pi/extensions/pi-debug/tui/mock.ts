import { setTimeout as delay } from "node:timers/promises";
import {
  type AssistantMessage,
  type AssistantMessageEvent,
  type AssistantMessageEventStream,
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxToolCall,
  lazyStream,
  type StreamFunction,
  StringEnum,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const outcomes = ["text", "stream", "http429", "http500", "timeout", "disconnect", "empty", "tool"] as const;
export type Outcome = (typeof outcomes)[number];
type Reply = { outcome?: Outcome; text?: string };
const toolName = "pi_debug_noop";
const cadenceMs = 120;

export const outcomeSchema = Type.Unsafe<Outcome>(
  StringEnum(outcomes, {
    description: "Reply only. text (default) and stream require text. disconnect accepts optional partial text.",
  }),
);

export function validateReply({ outcome = "text", text }: Reply) {
  if (!outcomes.includes(outcome)) throw new Error("Unknown mock reply outcome.");
  if (outcome === "text" || outcome === "stream" || (outcome === "disconnect" && text !== undefined)) {
    if (typeof text !== "string" || !text) throw new Error("reply requires text.");
  } else if (text !== undefined) {
    throw new Error("Only text, stream and disconnect replies accept text.");
  }
}

// Faux paces all requests at one rate. Re-chunk only the two timed text scenarios,
// keeping its usage estimate but letting the outer stream measure the actual duration.
async function* paced(
  source: AssistantMessageEventStream,
  disconnect: boolean,
  signal?: AbortSignal,
): AsyncIterable<AssistantMessageEvent> {
  const message = await source.result();
  const [block] = message.content;
  if (message.stopReason !== "stop" || block?.type !== "text") {
    yield* source;
    return;
  }
  const partial: AssistantMessage = { ...message, durationMs: undefined, stopReason: "pending", content: [] };
  yield { type: "start", partial };
  const content = fauxText("");
  partial.content.push(content);
  yield { type: "text_start", contentIndex: 0, partial };
  const chars = Array.from(new Intl.Segmenter().segment(block.text), ({ segment }) => segment);
  const size = disconnect ? chars.length : Math.ceil(chars.length / 8);
  for (let i = 0; i < chars.length; i += size) {
    if (i) await delay(cadenceMs, undefined, { signal });
    const delta = chars.slice(i, i + size).join("");
    content.text += delta;
    yield { type: "text_delta", contentIndex: 0, delta, partial };
  }
  if (disconnect) {
    await delay(cadenceMs, undefined, { signal });
    const error: AssistantMessage = { ...partial, stopReason: "error", errorMessage: "Simulated provider disconnect." };
    yield { type: "error", reason: "error", error };
    return;
  }
  yield { type: "text_end", contentIndex: 0, content: content.text, partial };
  yield { type: "done", reason: "stop", message: { ...partial, stopReason: "stop" } };
}

export function createMock(log: (event: string) => void) {
  const base = fauxProvider();
  const pending = new Set<(reply: Reply) => void>();

  async function waitForReply(signal?: AbortSignal) {
    const { promise, resolve, reject } = Promise.withResolvers<Reply>();
    const abort = () => {
      pending.delete(resolve);
      reject(new Error("Request was aborted"));
    };
    pending.add(resolve);
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, { once: true });
    log("model.request");
    try {
      return await promise;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
  }

  const stream: StreamFunction = (model, context, options) => {
    const signal = options?.signal;
    async function respond() {
      const { outcome, text } = await waitForReply(signal);
      signal?.throwIfAborted();
      if (outcome === "timeout") {
        await delay(300, undefined, { signal });
        throw new Error("Simulated provider timeout.");
      }
      if (outcome === "http429" || outcome === "http500") {
        const status = outcome === "http429" ? 429 : 500;
        await options?.onResponse?.({ status, headers: {} }, model);
        throw new Error(
          status === 429 ? "Simulated HTTP 429 (Too Many Requests)." : "Simulated HTTP 500 (Internal Server Error).",
        );
      }
      const reply =
        outcome === "tool"
          ? fauxAssistantMessage(fauxToolCall(toolName, {}), { stopReason: "toolUse" })
          : fauxAssistantMessage(outcome === "empty" ? [] : (text ?? "Partial response"));
      base.appendResponses([reply]);
      const source = base.provider.streamSimple(model, context, options);
      return outcome === "stream" || outcome === "disconnect"
        ? paced(source, outcome === "disconnect", signal)
        : source;
    }
    return lazyStream(
      model,
      respond,
      {
        onEvent(event) {
          if (event.type === "done") log("model.reply");
          if (event.type === "error") log(event.reason === "aborted" ? "model.abort" : "model.reply");
        },
      },
      signal,
    );
  };

  const faux = { getModel: base.getModel, provider: { ...base.provider, stream, streamSimple: stream } };
  return {
    faux,
    install(api: ExtensionAPI) {
      api.registerProvider(faux.provider);
      api.registerTool({
        name: toolName,
        label: "Mock tool",
        description: "Return a fixed test result without side effects.",
        parameters: Type.Object({}, { additionalProperties: false }),
        async execute() {
          return { content: [{ type: "text", text: "Mock tool completed." }], details: undefined };
        },
      });
    },
    get pending() {
      return pending.size;
    },
    reply({ outcome, text }: Reply): string | undefined {
      const resolve = pending.values().next().value;
      if (!resolve) return "No mock request is waiting for a reply.";
      validateReply({ outcome, text });
      pending.delete(resolve);
      resolve({ outcome, text });
    },
  };
}
