import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { ProviderCaptureState } from "./capture-state.js";

const MAX_EVENTS = 64;
const MAX_CALL_ID_LENGTH = 512;

type Observation =
  | { type: "agent_start" | "turn_start" | "agent_end" }
  | { type: "message_end" | "agent_settled"; aborted: boolean | null }
  | { type: "before_provider_request"; requestIndex: number }
  | { type: "after_provider_response"; requestIndex: number; status: number; responseHeaderLatencyMs: number | null }
  | { type: "first_text_delta"; requestIndex: number | null }
  | { type: "tool_execution_start"; toolName: string | null }
  | {
      type: "tool_execution_end";
      toolName: string | null;
      startSequence: number | null;
      durationMs: number | null;
      isError: boolean | null;
    };

type TimingEvent = Observation & { sequence: number; capturedAt: number };

interface PendingTool {
  start: Extract<TimingEvent, { type: "tool_execution_start" }>;
  pending: number;
  ambiguous: boolean;
}

interface RequestTiming {
  requestIndex: number;
  observedResponseCount: number;
  lastObservedStatus: number | null;
  responseHeaderLatencyMs: number | null;
  firstTextMs: number | null;
}

function summarize(events: readonly TimingEvent[]) {
  let agentStart: number | null = null;
  let requestStart: number | null = null;
  let latestAgentDurationMs: number | null = null;
  let lastCompletedAgentDurationMs: number | null = null;
  let latestAgentFirstTextMs: number | null = null;
  let latestRequest: RequestTiming | null = null;
  let endedToolCount = 0;
  let measuredToolCount = 0;
  let slowestTool: { sequence: number; toolName: string | null; durationMs: number } | null = null;

  for (const [index, event] of events.entries()) {
    if (event.capturedAt < events[index - 1]?.capturedAt) {
      // A wall-clock adjustment invalidates open spans, not Pi's monotonic execute() timings.
      agentStart = null;
      requestStart = null;
    }
    switch (event.type) {
      case "agent_start":
        agentStart = event.capturedAt;
        latestAgentDurationMs = null;
        latestAgentFirstTextMs = null;
        break;
      case "agent_end":
        latestAgentDurationMs = agentStart === null ? null : event.capturedAt - agentStart;
        lastCompletedAgentDurationMs = latestAgentDurationMs;
        agentStart = null;
        break;
      case "before_provider_request":
        requestStart = event.capturedAt;
        latestRequest = {
          requestIndex: event.requestIndex,
          observedResponseCount: 0,
          lastObservedStatus: null,
          responseHeaderLatencyMs: null,
          firstTextMs: null,
        };
        break;
      case "after_provider_response":
        if (latestRequest?.requestIndex === event.requestIndex) {
          latestRequest.observedResponseCount++;
          latestRequest.lastObservedStatus = event.status;
          latestRequest.responseHeaderLatencyMs = requestStart === null ? null : event.responseHeaderLatencyMs;
        }
        break;
      case "first_text_delta":
        if (agentStart !== null) latestAgentFirstTextMs ??= event.capturedAt - agentStart;
        if (requestStart !== null && latestRequest?.requestIndex === event.requestIndex) {
          latestRequest.firstTextMs = event.capturedAt - requestStart;
        }
        break;
      case "tool_execution_end":
        endedToolCount++;
        if (event.durationMs === null) break;
        measuredToolCount++;
        if (!slowestTool || event.durationMs > slowestTool.durationMs) {
          slowestTool = { sequence: event.sequence, toolName: event.toolName, durationMs: event.durationMs };
        }
        break;
    }
  }
  return {
    scope: "retained events",
    latestAgentDurationMs,
    lastCompletedAgentDurationMs,
    latestAgentFirstTextMs,
    latestRequest,
    endedToolCount,
    measuredToolCount,
    slowestTool,
    basis:
      "One run spans agent_start to agent_end. Request times include retries from before_provider_request. Header latency is not first text; the last status need not be final. Paired calls use Pi's execute() duration and can overlap. Null means unavailable.",
  };
}

export function createTiming(pi: ExtensionAPI, now: () => number, getCapture: () => ProviderCaptureState) {
  let recent: TimingEvent[] = [];
  let sequence = 0;
  let request: { requestIndex: number; capturedAt: number; awaitingResponse: boolean } | null = null;
  let awaitingText = false;
  const tools = new Map<string, PendingTool>();

  function reset() {
    recent = [];
    sequence = 0;
    request = null;
    awaitingText = false;
    tools.clear();
  }

  function prune(at: number) {
    const { policy } = getCapture();
    const limit = Math.min(MAX_EVENTS, policy.maxRecords);
    const oldest = at - policy.maxAgeMinutes * 60_000;
    recent = recent.filter(({ capturedAt }) => capturedAt >= oldest).slice(-limit);
    if (request && request.capturedAt < oldest) request = null;
    for (const [id, { start }] of tools) {
      if (!recent.includes(start)) tools.delete(id);
    }
    return limit;
  }

  function record<T extends Observation>(data: T, capturedAt = now()) {
    const event = { ...data, sequence: ++sequence, capturedAt };
    recent.push(event);
    prune(capturedAt);
    return event;
  }

  function boundary(type: "agent_start" | "turn_start" | "agent_end") {
    if (!getCapture().enabled) return;
    request = null;
    awaitingText = type !== "agent_end";
    tools.clear();
    record({ type });
  }

  pi.on("agent_start", () => boundary("agent_start"));
  pi.on("turn_start", () => boundary("turn_start"));
  pi.on("agent_end", () => boundary("agent_end"));
  pi.on("agent_settled", (event) => {
    if (!getCapture().enabled) return;
    request = null;
    awaitingText = false;
    tools.clear();
    record({ type: "agent_settled", aborted: typeof event.aborted === "boolean" ? event.aborted : null });
  });

  // Register after provider capture. A 2xx response closes openRequest before this handler runs.
  pi.on("before_provider_request", () => {
    const capture = getCapture();
    if (!capture.enabled) return;
    awaitingText = true;
    if (!capture.openRequest) {
      request = null;
      return;
    }
    const { requestIndex, capturedAt } = capture.openRequest.record;
    request = { requestIndex, capturedAt, awaitingResponse: true };
    record({ type: "before_provider_request", requestIndex }, capturedAt);
  });
  pi.on("after_provider_response", (event) => {
    const capture = getCapture();
    if (!capture.enabled || !request?.awaitingResponse) return;
    const response = capture.records.at(-1)?.response;
    if (!response || request.requestIndex !== response.requestIndex || response.status !== event.status) return;
    const { requestIndex, status, capturedAt, responseHeaderLatencyMs } = response;
    if (status < 100 || status > 599 || (!capture.openRequest && (status < 200 || status >= 300))) return;
    request.awaitingResponse = capture.openRequest !== null;
    record(
      {
        type: "after_provider_response",
        requestIndex,
        status,
        responseHeaderLatencyMs: capturedAt < request.capturedAt ? null : responseHeaderLatencyMs,
      },
      capturedAt,
    );
  });

  pi.on("message_update", ({ assistantMessageEvent: update }) => {
    if (!awaitingText || update?.type !== "text_delta" || !getCapture().enabled) return;
    if (typeof update.delta !== "string" || !update.delta) return;
    awaitingText = false;
    record({ type: "first_text_delta", requestIndex: request?.requestIndex ?? null });
  });
  pi.on("message_end", ({ message }) => {
    if (!getCapture().enabled || message?.role !== "assistant") return;
    request = null;
    awaitingText = false;
    record({ type: "message_end", aborted: message.stopReason ? message.stopReason === "aborted" : null });
  });

  pi.on("tool_execution_start", ({ toolCallId, toolName }) => {
    if (!getCapture().enabled) return;
    // A model can invent a tool name. Retain only bounded identifiers from the local registry.
    const known =
      typeof toolName === "string" &&
      /^[\w.-]{1,128}$/u.test(toolName) &&
      pi.getAllTools().some(({ name }) => name === toolName);
    const previous = tools.get(toolCallId);
    const start = record({ type: "tool_execution_start", toolName: known ? toolName : null });
    if (typeof toolCallId !== "string" || !toolCallId || toolCallId.length > MAX_CALL_ID_LENGTH) return;
    // A reused ID stays ambiguous until all overlapping calls have ended.
    tools.set(toolCallId, { start, pending: (previous?.pending ?? 0) + 1, ambiguous: previous !== undefined });
  });
  pi.on("tool_execution_end", ({ toolCallId, toolName, durationMs, isError }) => {
    if (!getCapture().enabled) return;
    const at = now();
    prune(at);
    const call = tools.get(toolCallId);
    if (call && --call.pending === 0) tools.delete(toolCallId);
    const start =
      call && !call.ambiguous && (!call.start.toolName || call.start.toolName === toolName) ? call.start : undefined;
    // Preflight, queuing and result hooks are not execution. Never substitute wall time for a missing duration.
    record(
      {
        type: "tool_execution_end",
        toolName: start?.toolName ?? null,
        startSequence: start?.sequence ?? null,
        durationMs:
          start && durationMs !== undefined && Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : null,
        isError: typeof isError === "boolean" ? isError : null,
      },
      at,
    );
  });

  function read() {
    if (!getCapture().enabled) reset();
    const limit = prune(now());
    let origin: number | null = recent[0]?.capturedAt ?? null;
    const events = recent.map((event, index) => {
      if (event.capturedAt < recent[index - 1]?.capturedAt) origin = null;
      return { ...event, elapsedMs: origin === null ? null : event.capturedAt - origin };
    });
    return {
      events: { limit, omittedCount: sequence - recent.length, recent: events },
      performance: summarize(recent),
    };
  }

  return { reset, read, prune: () => prune(now()) };
}

export type TimingReport = ReturnType<ReturnType<typeof createTiming>["read"]>;
