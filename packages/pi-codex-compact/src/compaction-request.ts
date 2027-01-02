import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  type Api,
  type Context,
  getCurrentTools,
  getSystemMessageText,
  type Model,
  type Provider,
  type Tool,
  type Usage,
} from "@earendil-works/pi-ai";
import {
  buildSessionContext,
  convertToLlm,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionEntry,
} from "@earendil-works/pi-coding-agent";
import {
  buildReplacementHistory,
  type CodexCheckpointDetails,
  checkpointMarker,
  latestCheckpoint,
  REPLACEMENT_BYTE_BUDGET,
} from "./checkpoint.js";
import { projectSessionCheckpointContext } from "./checkpoint-projection.js";
import {
  inspectFailureResponse,
  isOAuthOperationRejection,
  observeSseRejections,
  streamOperationRejection,
} from "./compaction-failure.js";
import { waitForCompaction } from "./compaction-ownership.js";
import { validateContextManagementHistory } from "./context-management.js";
import type { CompactionRoute } from "./model-api.js";
import { type RejectedRoutes, rejectionRouteKey } from "./rejection-state.js";
import { type RemoteCompactionRequest, requestRemoteCompaction } from "./remote.js";
import type { CodexCompactSettings } from "./settings.js";

export function activeTools(pi: ExtensionAPI): Tool[] {
  const available = new Map(pi.getAllTools().map((tool) => [tool.name, tool]));
  return pi.getActiveTools().flatMap((name) => {
    const tool = available.get(name);
    return tool
      ? [
          {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        ]
      : [];
  });
}

export function projectedCurrentMessages(
  entries: SessionEntry[],
  route: Extract<CompactionRoute, { kind: "remote" }>,
): { messages: AgentMessage[]; prior?: CodexCheckpointDetails } {
  const leafId = entries.at(-1)?.id ?? null;
  const session = buildSessionContext(entries, leafId);
  const prior = latestCheckpoint(entries);
  if (!prior) return { messages: session.messages };
  if (prior.details.api !== route.api || prior.details.profile !== route.profile) {
    throw new Error("The active opaque checkpoint belongs to an incompatible Responses API/profile");
  }
  const projected = projectSessionCheckpointContext(session.messages, entries, prior);
  if (!projected) {
    throw new Error(
      "The saved transcript cannot verify the previous opaque checkpoint projection. History preserved; " +
        "use /tree to branch before that checkpoint and compact the saved transcript there. Opaque state cannot be decoded locally.",
    );
  }
  return { messages: projected, prior: prior.details };
}

export type ProjectedHead = {
  route: string;
  leafId: string;
  text: string;
  layout?: "head-only" | "inline";
};

function sampledOnBranch(entries: SessionEntry[], head: ProjectedHead, model: Model<Api>): boolean {
  const anchor = entries.findIndex((entry) => entry.id === head.leafId);
  if (anchor < 0) return false;
  const next = entries.slice(anchor + 1).find((entry) => entry.type === "message");
  return (
    next?.message.role === "assistant" &&
    next.message.provider === model.provider &&
    next.message.model === model.id &&
    next.message.stopReason !== "error" &&
    next.message.stopReason !== "aborted"
  );
}

export type CodexRequestState = {
  projectedHead?: ProjectedHead;
  compressedImageModel?: string;
  forcePrompt?: boolean;
};

export type RequestAuth = Extract<
  Awaited<ReturnType<ExtensionContext["modelRegistry"]["getApiKeyAndHeaders"]>>,
  { ok: true }
>;

export async function resolveCompactionAuth(ctx: ExtensionContext, model: Model<Api>): Promise<RequestAuth> {
  const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
  if (!auth.ok) throw new Error(auth.error);
  return auth;
}

export type Attempt = {
  endpointKey?: string;
  paused?: boolean;
  sent?: boolean;
  rejection?: Error;
};

type RequestOptions = {
  pi: ExtensionAPI;
  entries: SessionEntry[];
  sessionId: string;
  provider: Provider;
  auth: RequestAuth;
  model: Model<Api>;
  route: Extract<CompactionRoute, { kind: "remote" }>;
  current: ReturnType<typeof projectedCurrentMessages>;
  systemPrompt?: string;
  thinkingLevel: ExtensionContext["thinkingLevel"];
  state: CodexRequestState;
  settings: CodexCompactSettings;
  rejected: RejectedRoutes;
  signal: AbortSignal;
  stillCurrent: () => boolean;
  attempt: Attempt;
  fetch?: typeof globalThis.fetch;
  background?: { imageSocket: boolean; onUsage: (usage: Usage) => void; acceptsEndpoint: (url: string) => boolean };
};

export function isChatGPTCodex(model: Model<Api>): boolean {
  return (
    model.api === "openai-codex-responses" &&
    model.provider === "openai-codex" &&
    model.baseUrl === "https://chatgpt.com/backend-api"
  );
}

export function requiresImageSocket(
  model: Model<Api>,
  route: RequestOptions["route"],
  compressedImageModel: string | undefined,
  messages: readonly AgentMessage[],
): boolean {
  return (
    route.protocol === "remote-v2" &&
    isChatGPTCodex(model) &&
    model.id === compressedImageModel &&
    messages.some((message) => message.role === "toolResult" && message.content.some((part) => part.type === "image"))
  );
}

export async function requestCheckpoint(options: RequestOptions) {
  const {
    pi,
    entries,
    sessionId,
    provider,
    auth,
    model,
    route,
    current,
    systemPrompt,
    thinkingLevel,
    settings,
    rejected,
    signal,
    stillCurrent,
    attempt,
    fetch,
    background,
  } = options;
  const { compressedImageModel, forcePrompt, projectedHead } = options.state;
  const publicRouteKey = rejectionRouteKey(model, route);
  let routeKey = publicRouteKey;
  const remoteController = new AbortController();
  const remoteSignal = AbortSignal.any([signal, remoteController.signal]);
  const recordRejection = (error: Error) => {
    if (!attempt.sent || !stillCurrent() || attempt.rejection) return;
    attempt.rejection = error;
    rejected.add(routeKey);
    rejected.observe(publicRouteKey, routeKey);
    queueMicrotask(() => remoteController.abort());
  };

  try {
    const codexV2 = route.protocol === "remote-v2" && model.api === "openai-codex-responses";
    const messages = convertToLlm(current.messages);
    let context: Context;
    if (!codexV2 || messages[0]?.role !== "system") {
      context = { systemPrompt, messages, tools: activeTools(pi) };
    } else if (forcePrompt && systemPrompt !== undefined) {
      const toolsAdded = getCurrentTools(messages);
      context = {
        messages: [
          {
            role: "system",
            content: systemPrompt,
            timestamp: messages[0].timestamp,
            ...(toolsAdded.length ? { toolsAdded } : {}),
          },
          ...messages.filter((message) => message.role !== "system"),
        ],
      };
    } else if (
      projectedHead?.route === publicRouteKey &&
      projectedHead.text !== getSystemMessageText(messages[0]) &&
      sampledOnBranch(entries, projectedHead, model) &&
      (projectedHead.layout === "inline" || !messages.some((message, i) => i > 0 && message.role === "system"))
    ) {
      const [head, ...tail] = messages;
      context = { messages: [{ ...head, content: projectedHead.text, sections: undefined }, ...tail] };
    } else {
      context = { messages };
    }
    const useSocket = !fetch && requiresImageSocket(model, route, compressedImageModel, messages);
    if (background && useSocket !== background.imageSocket) throw new Error("Background image transport changed");
    if (useSocket) {
      attempt.paused = rejected.isPaused(publicRouteKey);
      if (attempt.paused) throw new Error("Remote compaction route is paused after an OAuth operation rejection");
    }
    const request: RemoteCompactionRequest = {
      provider,
      model,
      context,
      sessionId: codexV2 ? sessionId : undefined,
      transport: useSocket ? (background ? "isolated-websocket" : "websocket") : "sse",
      protocol: route.protocol,
      profile: route.profile,
      thinkingLevel,
      apiKey: auth.apiKey,
      headers: auth.headers,
      env: auth.env,
      signal: remoteSignal,
      priorCheckpoint: current.prior
        ? {
            marker: checkpointMarker(current.prior.checkpointId),
            replacementHistory: current.prior.replacementHistory,
          }
        : undefined,
      requestTimeoutMs: settings.requestTimeoutMs,
      maxRetries: settings.maxRetries,
      onUsage: background?.onUsage,
      onSocketDispatch: () => {
        attempt.sent = true;
      },
      onProviderStreamEvent: (raw) => {
        const error = streamOperationRejection(raw);
        if (error) recordRejection(error);
      },
      fetch: async (input, init) => {
        if (!stillCurrent()) throw new Error("Compaction ownership changed before dispatch");
        const endpoint = input instanceof Request ? input.url : String(input);
        if (background && !background.acceptsEndpoint(endpoint)) throw new Error("Compaction backend changed");
        routeKey = rejectionRouteKey(model, route, endpoint);
        attempt.endpointKey = routeKey;
        rejected.observe(publicRouteKey, routeKey);
        attempt.paused = rejected.isPaused(publicRouteKey, routeKey);
        if (attempt.paused) {
          remoteController.abort();
          return Response.json(
            { error: { message: "Remote compaction route is paused after an OAuth operation rejection" } },
            { status: 409, headers: { "x-should-retry": "false" } },
          );
        }
        attempt.sent = true;
        const response = await (fetch ?? globalThis.fetch)(input, init);
        if (!stillCurrent()) {
          void response.body?.cancel().catch(() => undefined);
          throw new Error("Compaction ownership changed after response");
        }
        const signals = [
          remoteSignal,
          ...(init?.signal ? [init.signal] : []),
          ...(input instanceof Request ? [input.signal] : []),
        ];
        const requestSignal = AbortSignal.any(signals);
        const failure = await inspectFailureResponse(response, requestSignal);
        if (!stillCurrent()) {
          void failure.response.body?.cancel().catch(() => undefined);
          throw new Error("Compaction ownership changed during error inspection");
        }
        if (failure.rejection) recordRejection(failure.rejection);
        return route.protocol === "responses-compact"
          ? failure.response
          : observeSseRejections(failure.response, requestSignal, recordRejection);
      },
    };
    const response = await waitForCompaction(requestRemoteCompaction(request, stillCurrent), signal);
    if (!stillCurrent()) throw new Error("Compaction ownership changed");
    const replacementHistory =
      route.protocol === "context-management"
        ? validateContextManagementHistory(response.replacementHistory ?? [], {
            byteBudget: REPLACEMENT_BYTE_BUDGET,
            tokenBudget: settings.replacementTokenBudget,
          })
        : buildReplacementHistory(response.compactedOutput?.slice(0, -1) ?? response.promptInput, response.item, {
            tokenBudget: settings.replacementTokenBudget,
          });

    return { replacementHistory, usage: response.usage, transport: request.transport };
  } catch (error) {
    if (attempt.sent && isOAuthOperationRejection(error))
      recordRejection(error instanceof Error ? error : new Error(String(error)));
    throw error;
  } finally {
    remoteController.abort();
  }
}
