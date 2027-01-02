import { normalizeContext } from "@earendil-works/pi-ai";
import {
  CodexCompactionProtocolError,
  type CollectedCompaction,
  collectCompactionSse,
  createCompactionCollector,
  MAX_SSE_BYTES,
  prepareRemoteCompactionPayload,
} from "./protocol.js";
import { collectProviderUsage } from "./remote-shared.js";
import {
  abortError,
  assertPreparedInput,
  codexReasoningEffort,
  isJsonObject,
  type RemoteCompactionRequest,
  type RemoteCompactionResponse,
} from "./remote-types.js";

const CODEX_PROMPT_CACHE_KEY_MAX_LENGTH = 64;

function triggersSocketRetry(event: unknown): boolean {
  if (!isJsonObject(event) || (event.type !== "error" && event.type !== "response.failed")) return false;
  const error = event.type === "response.failed" && isJsonObject(event.response) ? event.response.error : event.error;
  const code =
    event.type === "error" && typeof event.code === "string"
      ? event.code
      : isJsonObject(error)
        ? error.code
        : undefined;
  return code === "websocket_connection_limit_reached" || code === "previous_response_not_found";
}

export async function requestRemoteCompactionV2(request: RemoteCompactionRequest): Promise<RemoteCompactionResponse> {
  if (request.signal.aborted) throw abortError();
  const isolated = request.transport === "isolated-websocket";
  let sentInput: ReturnType<typeof assertPreparedInput> | undefined;
  const inspections: Promise<{ ok: true; value: CollectedCompaction } | { ok: false; error: unknown }>[] = [];
  const baseFetch = request.fetch ?? globalThis.fetch;
  const inspectedFetch: typeof globalThis.fetch = async (input, init) => {
    if (isolated) throw new CodexCompactionProtocolError("Background image compaction cannot fall back to HTTP");
    const response = await baseFetch(input, init);
    if (!response.ok || !response.body) return response;
    const [providerBody, inspectionBody] = response.body.tee();
    const inspection = collectCompactionSse(inspectionBody, { signal: request.signal }).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    inspections.push(inspection);
    return new Response(providerBody, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };

  const socket = isolated || request.transport === "websocket" ? createCompactionCollector() : undefined;
  let socketBytes = 0;
  const context = normalizeContext(request.context);
  const reasoningEffort = codexReasoningEffort(request);
  if (socket) request.onSocketDispatch?.();
  const stream = request.provider.stream(request.model, context, {
    apiKey: request.apiKey,
    headers: request.headers,
    env: request.env,
    signal: request.signal,
    reasoningEffort,
    transport: socket ? "websocket" : "sse",
    sessionId: isolated ? undefined : request.sessionId,
    cacheRetention: isolated || !request.sessionId ? "none" : undefined,
    timeoutMs: request.requestTimeoutMs ?? 5 * 60 * 1000,
    maxRetries: isolated ? 0 : (request.maxRetries ?? 2),
    fetch: inspectedFetch,
    onProviderStreamEvent(event) {
      request.onProviderStreamEvent?.(event);
      if (isolated && triggersSocketRetry(event))
        throw new CodexCompactionProtocolError("Background image compaction cannot retry the socket");
      if (!socket || inspections.length) return;
      socketBytes += Buffer.byteLength(JSON.stringify(event));
      if (socketBytes > MAX_SSE_BYTES)
        throw new CodexCompactionProtocolError("Remote compaction stream exceeded the size limit");
      socket.observe(
        isJsonObject(event) && event.type === "response.done" ? { ...event, type: "response.completed" } : event,
      );
    },
    onPayload: (payload) => {
      const prepared = prepareRemoteCompactionPayload(payload, request.priorCheckpoint);
      if (isolated && request.sessionId)
        prepared.prompt_cache_key = Array.from(request.sessionId).slice(0, CODEX_PROMPT_CACHE_KEY_MAX_LENGTH).join("");
      sentInput = assertPreparedInput(prepared).slice(0, -1);
      return prepared;
    },
  });

  const usage = await collectProviderUsage(stream, request.signal, request.onUsage);
  if (!sentInput) {
    throw new CodexCompactionProtocolError("Provider did not expose a request payload");
  }
  if (socket && inspections.length === 0) {
    const { item, completedResponse } = socket.finish();
    if (isolated && completedResponse?.status !== "completed")
      throw new CodexCompactionProtocolError("Background image compaction did not complete");
    return { item, promptInput: sentInput, usage };
  }
  if (inspections.length !== 1) {
    throw new CodexCompactionProtocolError(
      `Provider exposed ${inspections.length} successful SSE responses; expected exactly one`,
    );
  }
  const inspection = await inspections[0];
  if (request.signal.aborted) throw abortError();
  if (!inspection.ok) throw inspection.error;
  return { item: inspection.value.item, promptInput: sentInput, usage };
}
