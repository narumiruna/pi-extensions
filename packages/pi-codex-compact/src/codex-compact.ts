import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { type Api, getSystemMessageText, type Model } from "@earendil-works/pi-ai";
import {
  type BeforeAgentStartEvent,
  convertToLlm,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionBeforeCompactEvent,
  type TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { AsyncCompaction } from "./async-compaction.js";
import {
  type AsyncDecision,
  type CodexCheckpointDetails,
  checkpointMarker,
  createCheckpointDetails,
  fallbackSummary,
  fingerprintMessage,
  hasActiveCheckpointClaim,
  latestCheckpoint,
  parseCheckpointDetails,
} from "./checkpoint.js";
import {
  checkpointIssuerRequest,
  PLAINTEXT_CHECKPOINT_TYPE,
  plaintextCheckpointMessages,
  savedPlaintextCheckpoint,
} from "./checkpoint-portability.js";
import { projectedKeptMessages, projectSessionCheckpointContext } from "./checkpoint-projection.js";
import { recoverCheckpoint, summarizeCheckpoint, summaryPrefix } from "./checkpoint-recovery.js";
import { compactionFailureDetail, compactionFailureMessage } from "./compaction-failure.js";
import { captureCompactionBranch, waitForCompaction } from "./compaction-ownership.js";
import {
  type Attempt,
  activeTools,
  type CodexRequestState,
  type ProjectedHead,
  projectedCurrentMessages,
  requestCheckpoint,
  resolveCompactionAuth,
} from "./compaction-request.js";
import { resolveCompactionRoute } from "./model-api.js";
import { NativeHandoff, type NativeHandoffOwner, stopNativeCacheWarm } from "./native-handoff.js";
import { hasCheckpointMarker, rewriteCheckpointMarker } from "./protocol.js";
import { RejectedRoutes, rejectionRouteKey } from "./rejection-state.js";
import { isJsonObject } from "./remote-types.js";
import {
  allowsNativeRecovery,
  type CodexCompactSettings,
  type CodexCompactSettingsRuntime,
  type CodexCompactSettingsState,
  createCodexCompactSettingsRuntime,
} from "./settings.js";
import { terminalText } from "./terminal.js";

const STATUS_KEY = "codex-compact";
const CONTINUATION_TYPE = "codex-compact:continue-v1";
const CONTINUATION_MESSAGE =
  "Conversation compaction is complete. Continue unfinished work under the original conversation instructions, " +
  "using tools when needed. If the work is already complete, provide the final result without repeating completed actions.";

function activeCheckpoint(ctx: ExtensionContext) {
  return latestCheckpoint(ctx.sessionManager.getBranch());
}

function isCheckpointCompatible(
  details: CodexCheckpointDetails,
  model: Model<Api> | undefined,
  settings: CodexCompactSettings,
): boolean {
  const route = resolveCompactionRoute(model, settings);
  return (
    route.kind === "remote" &&
    model !== undefined &&
    model.provider === details.provider &&
    route.api === details.api &&
    route.profile === details.profile
  );
}

function keptMessages(event: SessionBeforeCompactEvent): AgentMessage[] {
  const leafId = event.branchEntries.at(-1)?.id ?? null;
  return projectedKeptMessages(event.branchEntries, leafId, event.preparation.firstKeptEntryId);
}

function notifyFailure(
  ctx: ExtensionContext,
  error: unknown,
  settings: CodexCompactSettings,
  requestValues: readonly string[],
  checkpointPresent = false,
  routePaused = true,
): void {
  if (!ctx.hasUI || !settings.notifyOnFallback) return;
  const diagnosis = compactionFailureMessage(error, requestValues);
  const message = routePaused
    ? diagnosis
    : diagnosis.replace(
        "This route is paused for this session; /reload retries it. ",
        "This failure did not pause the route. ",
      );
  ctx.ui.notify(
    checkpointPresent
      ? message.replace(
          "Responses compaction failed; using Pi compaction. ",
          "Responses compaction failed; applying checkpoint recovery (summary or safe cancellation). ",
        )
      : message,
    "warning",
  );
}

function sessionStillOwned(ctx: ExtensionContext, sessionId: string, signal: AbortSignal): boolean {
  return !signal.aborted && ctx.sessionManager.getSessionId() === sessionId;
}

function observedPromptLayout(payload: unknown, text: string, model: Model<Api> | undefined): ProjectedHead["layout"] {
  if (!isJsonObject(payload) || !Array.isArray(payload.input)) return;
  const input: unknown[] = payload.input;
  const index = input.findIndex((item) => isJsonObject(item) && item.type !== "additional_tools");
  const first = input[index];
  if (!isJsonObject(first) || first.role !== "developer" || first.content !== text) return;
  const compat = model?.compat;
  if (compat && "supportsMidConvoSystemMessages" in compat && compat.supportsMidConvoSystemMessages) {
    const inline = input.some(
      (item, i) => i > index && isJsonObject(item) && item.type !== "additional_tools" && item.role === "developer",
    );
    if (inline) return "inline";
  }
  return "head-only";
}

async function compactRemotely(
  pi: ExtensionAPI,
  event: SessionBeforeCompactEvent,
  ctx: ExtensionContext,
  settings: CodexCompactSettings,
  ownerSignal: AbortSignal,
  rejected: RejectedRoutes,
  isCurrent: () => boolean,
  ownsStatus: () => boolean,
  state: CodexRequestState,
  background?: AsyncCompaction,
  fetch?: typeof globalThis.fetch,
) {
  const model = ctx.model;
  const route = resolveCompactionRoute(model, settings);
  const ownership = AbortSignal.any([event.signal, ownerSignal]);
  const deadline = new AbortController();
  const signal = AbortSignal.any([ownership, deadline.signal]);
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (signal.aborted || route.kind === "native" || !model) {
    background?.cancel();
    return { cancel: true };
  }
  const attempt: Attempt = {};
  const sessionId = ctx.sessionManager.getSessionId();
  const checkpoint = latestCheckpoint(event.branchEntries);
  const checkpointPresent = hasActiveCheckpointClaim(event.branchEntries);
  const branchIsCurrent = captureCompactionBranch(event.branchEntries);
  const systemPrompt = ctx.getSystemPrompt?.();
  const tools = JSON.stringify([pi.getActiveTools(), activeTools(pi)]);
  const stillOwned = () =>
    sessionStillOwned(ctx, sessionId, ownership) &&
    isCurrent() &&
    ctx.getSystemPrompt?.() === systemPrompt &&
    JSON.stringify([pi.getActiveTools(), activeTools(pi)]) === tools &&
    branchIsCurrent(ctx.sessionManager.getBranch());
  const stillCurrent = () => !deadline.signal.aborted && stillOwned();
  const cancelOnTimeout = () => {
    if (ctx.hasUI && settings.notifyOnFallback)
      ctx.ui.notify("Responses compaction timed out; compaction cancelled and history preserved.", "warning");
    return { cancel: true };
  };
  let requestValues: string[] = [];
  ctx.ui.setStatus(
    STATUS_KEY,
    route.protocol === "context-management"
      ? "Responses Context Management…"
      : route.protocol === "remote-v2"
        ? "Responses Remote V2…"
        : "Responses Compact API…",
  );
  try {
    if (checkpointPresent && !checkpoint)
      throw new Error("The active opaque checkpoint is invalid or unsupported; history preserved");
    let asyncDecision: AsyncDecision | undefined;
    if (
      settings.asyncCompaction &&
      route.protocol === "remote-v2" &&
      event.reason === "threshold" &&
      !event.willRetry &&
      event.preparation.settings.enabled &&
      event.customInstructions === undefined
    ) {
      const result = await background?.take(event, ctx, signal).catch(() => "foreground_failed" as const);
      if (!stillCurrent()) return { cancel: true };
      if (result && typeof result !== "string") return { compaction: result };
      asyncDecision = result ?? "foreground_no_job";
    } else {
      background?.cancel();
    }
    timer = setTimeout(() => deadline.abort(new Error("Responses compaction timed out")), settings.requestTimeoutMs);
    const auth = await waitForCompaction(resolveCompactionAuth(ctx, model), signal);
    if (!stillCurrent()) return { cancel: true };
    requestValues = [auth.apiKey, ...Object.values(auth.headers ?? {}), ...Object.values(auth.env ?? {})].filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    );
    const provider = ctx.modelRegistry.getProvider(model.provider);
    if (!provider) throw new Error("The active Responses provider is unavailable");
    const current = projectedCurrentMessages(event.branchEntries, route);
    if (checkpoint && current.prior && checkpoint.details.provider !== model.provider) {
      if (settings.checkpointRecovery === "cancel") return { cancel: true };
      ctx.ui.setStatus(STATUS_KEY, "Transferring checkpoint through its issuing provider…");
      const messages = summaryPrefix(current.messages, keptMessages(event), fingerprintMessage);
      const request = await checkpointIssuerRequest(ctx, checkpoint, messages, settings, signal, stillCurrent, fetch);
      if (!stillCurrent()) return { cancel: true };
      const compaction = await recoverCheckpoint(request, event).catch(() => {
        throw new Error("Checkpoint transfer through its issuing provider failed; history preserved");
      });
      if (!stillCurrent()) return { cancel: true };
      return { compaction };
    }
    const { replacementHistory, usage, transport } = await requestCheckpoint({
      pi,
      entries: event.branchEntries,
      sessionId,
      provider,
      auth,
      model,
      route,
      current,
      systemPrompt,
      thinkingLevel: ctx.thinkingLevel,
      state,
      settings,
      rejected,
      signal,
      stillCurrent,
      attempt,
      fetch,
    });
    if (!stillCurrent()) return { cancel: true };
    if (asyncDecision === "foreground_image" && transport !== "websocket") asyncDecision = "foreground_no_job";
    const details = createCheckpointDetails({
      provider: model.provider,
      api: route.api,
      profile: route.profile,
      modelId: model.id,
      protocol: route.protocol,
      replacementHistory,
      keptMessages: keptMessages(event),
      asyncDecision,
    });
    return {
      compaction: {
        summary: fallbackSummary(details.checkpointId),
        firstKeptEntryId: event.preparation.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
        usage,
        details,
      },
    };
  } catch (error) {
    clearTimeout(timer);
    if (!stillOwned()) return { cancel: true };
    const canRecover = checkpoint?.details.provider === model.provider && settings.checkpointRecovery === "summarize";
    if (deadline.signal.aborted && (!attempt.sent || !canRecover)) return cancelOnTimeout();

    if (!attempt.paused || attempt.sent)
      notifyFailure(
        ctx,
        attempt.rejection ?? error,
        settings,
        requestValues,
        checkpointPresent,
        rejected.has(attempt.endpointKey ?? rejectionRouteKey(model, route)),
      );
    if (!checkpointPresent) return undefined;
    if (!canRecover) return { cancel: true };
    const recoveryAuth = new AbortController();
    let nativeFallbackAllowed = false;
    try {
      const current = projectedCurrentMessages(event.branchEntries, route);
      if (!current.prior) throw new Error("Checkpoint recovery lost its checkpoint");
      const messages = summaryPrefix(current.messages, keptMessages(event), fingerprintMessage);
      nativeFallbackAllowed = true;
      const started = performance.now();
      timer = setTimeout(() => recoveryAuth.abort(), settings.requestTimeoutMs);
      const auth = await waitForCompaction(
        resolveCompactionAuth(ctx, model),
        AbortSignal.any([ownership, recoveryAuth.signal]),
      );
      clearTimeout(timer);
      if (!stillOwned()) return { cancel: true };
      requestValues = [
        ...requestValues,
        auth.apiKey,
        ...Object.values(auth.headers ?? {}),
        ...Object.values(auth.env ?? {}),
      ].filter((value): value is string => typeof value === "string" && value.length > 0);
      const provider = ctx.modelRegistry.getProvider(model.provider);
      if (!provider) throw new Error("The active Responses provider is unavailable");
      const context = { systemPrompt: ctx.getSystemPrompt(), messages: convertToLlm(messages), tools: [] };
      ctx.ui.setStatus(STATUS_KEY, "Checkpoint recovery summary…");
      const remaining = settings.requestTimeoutMs - Math.floor(performance.now() - started);
      if (remaining <= 0) return cancelOnTimeout();
      const compaction = await recoverCheckpoint(
        {
          provider,
          model,
          context,
          profile: route.profile,
          protocol: route.protocol,
          thinkingLevel: ctx.thinkingLevel,
          apiKey: auth.apiKey,
          headers: auth.headers,
          env: auth.env,
          signal: ownership,
          priorCheckpoint: {
            marker: checkpointMarker(current.prior.checkpointId),
            replacementHistory: current.prior.replacementHistory,
          },
          requestTimeoutMs: remaining,
          maxRetries: settings.maxRetries,
          fetch: async (input, init) => {
            if (!stillOwned()) throw new Error("Checkpoint recovery ownership changed before dispatch");
            const endpoint = new URL(input instanceof Request ? input.url : String(input));
            if (route.protocol === "responses-compact") endpoint.pathname += "/compact";
            if (attempt.endpointKey && rejectionRouteKey(model, route, endpoint.toString()) !== attempt.endpointKey) {
              nativeFallbackAllowed = false;
              return Response.json(
                { error: { message: "Checkpoint recovery backend changed before dispatch" } },
                { status: 400, headers: { "x-should-retry": "false" } },
              );
            }
            return (fetch ?? globalThis.fetch)(input, init);
          },
        },
        event,
      );
      if (!stillOwned()) return { cancel: true };
      return { compaction };
    } catch (recoveryError) {
      if (!stillOwned()) return { cancel: true };
      if (recoveryAuth.signal.aborted) return cancelOnTimeout();
      if (ctx.hasUI && settings.notifyOnFallback) {
        const outcome = nativeFallbackAllowed
          ? "using Pi native compaction. Older context stored only in the opaque checkpoint may be lost."
          : "compaction cancelled and history preserved.";
        ctx.ui.notify(
          `Checkpoint recovery could not complete; ${outcome} ${compactionFailureDetail(recoveryError, requestValues)}`,
          "warning",
        );
      }
      return nativeFallbackAllowed ? undefined : { cancel: true };
    }
  } finally {
    clearTimeout(timer);
    if (!ownerSignal.aborted && ctx.sessionManager.getSessionId() === sessionId && ownsStatus())
      ctx.ui.setStatus(STATUS_KEY, undefined);
  }
}

export function createCodexCompactExtension(
  options: { fetch?: typeof globalThis.fetch; settingsRuntime?: CodexCompactSettingsRuntime } = {},
): (pi: ExtensionAPI) => void {
  return (pi) => {
    const providerWarnings = new Set<string>();
    const settingsRuntime = options.settingsRuntime ?? createCodexCompactSettingsRuntime();
    type ContinuationRun = {
      used: boolean;
      pending?: {
        checkpointId: string;
        routeKey: string;
        settingsKey: string;
        entryId?: string;
      };
    };
    type Owner = CodexRequestState &
      NativeHandoffOwner & {
        rejected: RejectedRoutes;
        sessionId: string;
        pendingPrompt?: WeakRef<BeforeAgentStartEvent["systemPromptOptions"]>;
        operation?: AbortController;
        background?: AsyncCompaction;
        native?: NativeHandoff;
        turnModel?: Model<Api>;
        run?: ContinuationRun;
      };
    const handoff = (owner: Owner) => {
      owner.native ??= new NativeHandoff(pi, settingsRuntime, owner, options.fetch);
      return owner.native;
    };
    const cancelHandoff = (owner: Owner) => {
      owner.native?.cancel();
      owner.native = undefined;
    };
    const clearRun = (owner: Owner) => {
      cancelHandoff(owner);
      owner.nativeLossOffered = false;
      owner.turnModel = undefined;
      owner.run = undefined;
      owner.pendingPrompt = undefined;
      owner.forcePrompt = undefined;
      owner.projectedHead = undefined;
    };
    const owners = new WeakMap<object, Owner>();
    const ownerFor = (ctx: ExtensionContext): Owner => {
      let owner = owners.get(ctx.sessionManager);
      const sessionId = ctx.sessionManager.getSessionId();
      if (owner?.controller.signal.aborted) return owner;
      if (!owner || owner.sessionId !== sessionId) {
        owner?.controller.abort();
        if (owner) ctx.ui.setStatus(STATUS_KEY, undefined);
        owner = { controller: new AbortController(), rejected: new RejectedRoutes(), sessionId };
        owners.set(ctx.sessionManager, owner);
      }
      return owner;
    };

    const cancelOperation = (ctx: ExtensionContext) => {
      const owner = owners.get(ctx.sessionManager);
      if (owner) cancelHandoff(owner);
      const operation = owner?.operation;
      if (!owner || !operation) return;
      operation.abort();
      if (owners.get(ctx.sessionManager) === owner && owner.operation === operation) {
        owner.operation = undefined;
        ctx.ui.setStatus(STATUS_KEY, undefined);
      }
    };

    const onTurnEnd = (event: TurnEndEvent, ctx: ExtensionContext) => {
      if (!settingsRuntime.get().settings.asyncCompaction) return;
      const owner = ownerFor(ctx);
      if (owner.operation || owner.controller.signal.aborted) return;
      owner.background ??= new AsyncCompaction(pi, settingsRuntime, owner, options.fetch);
      try {
        owner.background.start(event, ctx);
      } catch {
        owner.background.cancel();
      }
    };
    let unsubscribeTurnEnd: (() => void) | undefined;
    const syncTurnEnd = () => {
      const { enabled, asyncCompaction } = settingsRuntime.get().settings;
      if (enabled && asyncCompaction) {
        unsubscribeTurnEnd ??= pi.on("turn_end", onTurnEnd);
      } else {
        unsubscribeTurnEnd?.();
        unsubscribeTurnEnd = undefined;
      }
    };
    syncTurnEnd();

    pi.registerCommand("codex-compact", {
      description: "Compact now or configure Responses compaction",
      handler: async (args, ctx) => {
        if (args.trim()) throw new Error("Usage: /codex-compact");
        const owner = ownerFor(ctx);
        const controller = owner.controller;
        const { showCodexCompactMenu } = await import("./settings-menu.js");
        if (owners.get(ctx.sessionManager) !== owner || controller.signal.aborted) return;
        await showCodexCompactMenu(settingsRuntime, ctx, {
          signal: controller.signal,
          onSettingsChanged: () => {
            cancelHandoff(owner);
            owner.background?.cancel();
            if (!owner.controller.signal.aborted) syncTurnEnd();
          },
          isCurrent: () =>
            owners.get(ctx.sessionManager) === owner &&
            !controller.signal.aborted &&
            ctx.sessionManager.getSessionId() === owner.sessionId,
          isPaused: () => {
            const route = resolveCompactionRoute(ctx.model, settingsRuntime.get().settings);
            return (
              !!ctx.model && route.kind === "remote" && owner.rejected.isPaused(rejectionRouteKey(ctx.model, route))
            );
          },
          hasCheckpoint: () => hasActiveCheckpointClaim(ctx.sessionManager.getBranch()),
          canReplayCheckpoint: () => {
            const checkpoint = activeCheckpoint(ctx);
            return (
              !!checkpoint && isCheckpointCompatible(checkpoint.details, ctx.model, settingsRuntime.get().settings)
            );
          },
        });
      },
    });

    pi.on("session_start", async (_event, ctx) => {
      owners.get(ctx.sessionManager)?.controller.abort();
      const owner: Owner = {
        controller: new AbortController(),
        rejected: new RejectedRoutes(),
        sessionId: ctx.sessionManager.getSessionId(),
      };
      owners.set(ctx.sessionManager, owner);
      ctx.ui.setStatus(STATUS_KEY, undefined);
      const sessionId = ctx.sessionManager.getSessionId();
      providerWarnings.clear();
      let state: Readonly<CodexCompactSettingsState>;
      try {
        state = await settingsRuntime.reload(owner.controller.signal);
      } catch (error) {
        if (
          owner.controller.signal.aborted ||
          owners.get(ctx.sessionManager) !== owner ||
          ctx.sessionManager.getSessionId() !== sessionId
        )
          return;
        if (ctx.hasUI) {
          ctx.ui.notify(
            `Could not load pi-codex-compact.json; using defaults. ${terminalText(error instanceof Error ? error.message : String(error))}`,
            "warning",
          );
        }
        return;
      }
      if (
        owner.controller.signal.aborted ||
        owners.get(ctx.sessionManager) !== owner ||
        ctx.sessionManager.getSessionId() !== sessionId
      ) {
        return;
      }
      syncTurnEnd();
      if (ctx.hasUI && state.kind === "invalid") {
        ctx.ui.notify(
          `Invalid pi-codex-compact.json; using defaults without overwriting it. ${terminalText(state.issue ?? "unknown validation error")}`,
          "warning",
        );
      }
    });

    pi.on("before_agent_start", (event, ctx) => {
      const owner = ownerFor(ctx);
      if (owner.controller.signal.aborted) return;
      owner.run = { used: false };
      owner.projectedHead = undefined;
      owner.pendingPrompt = event.systemPromptOptions && new WeakRef(event.systemPromptOptions);
      owner.forcePrompt = false;
    });

    pi.on("agent_start", (_event, ctx) => {
      const owner = owners.get(ctx.sessionManager);
      if (!owner?.pendingPrompt) return;
      owner.forcePrompt = owner.pendingPrompt.deref()?.forceSystemPrompt !== undefined;
      owner.pendingPrompt = undefined;
    });

    pi.on("turn_start", (_event, ctx) => {
      ownerFor(ctx).turnModel = ctx.model;
    });

    pi.on("provider_stream_event", (event, ctx) => {
      if (event.provider !== "openai-codex" || event.api !== "openai-codex-responses") return;
      const data = event.data;
      if (!isJsonObject(data) || (data.type !== "response.completed" && data.type !== "response.done")) return;
      const image = isJsonObject(data.response) ? data.response.image : undefined;
      ownerFor(ctx).compressedImageModel =
        isJsonObject(image) && image.context_compression === "enabled" ? event.model : undefined;
    });

    pi.on("session_before_compact", (event, ctx) => {
      const owner = ownerFor(ctx);
      const run = owner.run;
      const forcePrompt = owner.forcePrompt;
      const projectedHead =
        event.reason === "threshold" && owner.projectedHead?.layout ? owner.projectedHead : undefined;
      owner.projectedHead = undefined;
      if (run) run.pending = undefined;
      const settings = settingsRuntime.get().settings;
      const model = ctx.model;
      const route = resolveCompactionRoute(model, settings);
      if (route.kind === "native") {
        owner.background?.cancel();
        if (owner.operation) cancelOperation(ctx);
        if (owner.controller.signal.aborted || event.signal.aborted) return { cancel: true };
        if (
          !settings.enabled ||
          !(hasActiveCheckpointClaim(event.branchEntries) || hasActiveCheckpointClaim(ctx.sessionManager.getBranch()))
        )
          return;
        if (owner.turnModel && owner.turnModel !== model) return { cancel: true };
        return handoff(owner)
          .compact(ctx, event)
          .catch(() => ({ cancel: true }));
      }
      cancelOperation(ctx);
      const operation = new AbortController();
      owner.operation = operation;
      const key = model && rejectionRouteKey(model, route);
      const isCurrent = () => {
        if (owners.get(ctx.sessionManager) !== owner || owner.operation !== operation || operation.signal.aborted)
          return false;
        const currentSettings = settingsRuntime.get().settings;
        const currentRoute = resolveCompactionRoute(ctx.model, currentSettings);
        return (
          owner.forcePrompt === forcePrompt &&
          JSON.stringify(currentSettings) === JSON.stringify(settings) &&
          (key === undefined ||
            (!!ctx.model && currentRoute.kind === "remote" && rejectionRouteKey(ctx.model, currentRoute) === key))
        );
      };
      return compactRemotely(
        pi,
        event,
        ctx,
        settings,
        AbortSignal.any([owner.controller.signal, operation.signal]),
        owner.rejected,
        isCurrent,
        () => owners.get(ctx.sessionManager) === owner && owner.operation === operation,
        { compressedImageModel: owner.compressedImageModel, forcePrompt, projectedHead },
        owner.background,
        options.fetch,
      )
        .then((result) => {
          const details =
            result && "compaction" in result ? parseCheckpointDetails(result.compaction?.details) : undefined;
          if (
            run &&
            owner.run === run &&
            !run.used &&
            isCurrent() &&
            !owner.controller.signal.aborted &&
            event.reason !== "manual" &&
            !event.willRetry &&
            route.kind === "remote" &&
            route.protocol === "context-management" &&
            key &&
            details?.protocol === "context-management"
          ) {
            run.pending = { checkpointId: details.checkpointId, routeKey: key, settingsKey: JSON.stringify(settings) };
          }
          return result;
        })
        .finally(() => {
          if (owner.operation === operation) owner.operation = undefined;
          operation.abort();
        });
    });

    pi.on("session_compact", (event, ctx) => {
      const owner = owners.get(ctx.sessionManager);
      if (owner) cancelHandoff(owner);
      owner?.background?.cancel();
      const run = owner?.run;
      const pending = run?.pending;
      if (!owner || !run || !pending || pending.entryId) return;
      const checkpoint = activeCheckpoint(ctx);
      if (
        !owner.controller.signal.aborted &&
        owner.sessionId === ctx.sessionManager.getSessionId() &&
        event.fromExtension &&
        event.reason !== "manual" &&
        !event.willRetry &&
        checkpoint?.entry.id === event.compactionEntry.id &&
        checkpoint.details.checkpointId === pending.checkpointId
      ) {
        pending.entryId = checkpoint.entry.id;
      } else {
        run.pending = undefined;
      }
    });

    pi.on("agent_before_settle", (event, ctx) => {
      const owner = owners.get(ctx.sessionManager);
      const run = owner?.run;
      const pending = run?.pending;
      if (!owner || !run || !pending?.entryId) return;
      run.pending = undefined;
      const settings = settingsRuntime.get().settings;
      const route = resolveCompactionRoute(ctx.model, settings);
      const checkpoint = activeCheckpoint(ctx);
      if (
        run.used ||
        owner.controller.signal.aborted ||
        ctx.signal?.aborted ||
        owner.sessionId !== ctx.sessionManager.getSessionId() ||
        event.outcome !== "completed" ||
        route.kind !== "remote" ||
        route.protocol !== "context-management" ||
        !ctx.model ||
        rejectionRouteKey(ctx.model, route) !== pending.routeKey ||
        JSON.stringify(settings) !== pending.settingsKey ||
        checkpoint?.entry.id !== pending.entryId ||
        checkpoint.details.checkpointId !== pending.checkpointId ||
        !isCheckpointCompatible(checkpoint.details, ctx.model, settings) ||
        (event.continue && event.context.canContinue) ||
        (ctx.hasPendingMessages() && event.context.canContinue) ||
        !projectSessionCheckpointContext(event.context.contextMessages, ctx.sessionManager.getBranch(), checkpoint)
      ) {
        return;
      }
      run.used = true;
      return {
        entries: [
          ...event.entries,
          {
            type: "custom_message" as const,
            customType: CONTINUATION_TYPE,
            content: CONTINUATION_MESSAGE,
            display: false,
            details: { checkpointId: pending.checkpointId },
          },
        ],
        continue: true,
      };
    });

    pi.on("session_compact_failed", (_event, ctx) => {
      const owner = owners.get(ctx.sessionManager);
      owner?.background?.cancel();
      const run = owner?.run;
      if (run) run.pending = undefined;
    });

    pi.on("agent_settled", (_event, ctx) => {
      const owner = owners.get(ctx.sessionManager);
      if (owner) clearRun(owner);
    });

    pi.on("cache_warming_decision", (_event, ctx) => {
      const state = settingsRuntime.get();
      if (resolveCompactionRoute(ctx.model, state.settings).kind !== "native") return;
      try {
        if (stopNativeCacheWarm(ctx, owners.get(ctx.sessionManager), allowsNativeRecovery(state)))
          return { action: "stop" };
      } catch {
        return { action: "stop" };
      }
    });

    pi.on("context_with_system", async (event, ctx) => {
      const settings = settingsRuntime.get().settings;
      const state = owners.get(ctx.sessionManager);
      if (state?.forcePrompt === false) {
        state.projectedHead = undefined;
        const head = event.messages[0];
        const model = ctx.model;
        const route = resolveCompactionRoute(model, settings);
        if (
          model?.api === "openai-codex-responses" &&
          route.kind === "remote" &&
          route.protocol === "remote-v2" &&
          head?.role === "system"
        ) {
          const leafId = ctx.sessionManager.getLeafId?.();
          if (leafId)
            state.projectedHead = {
              route: rejectionRouteKey(model, route),
              leafId,
              text: getSystemMessageText(head),
            };
        }
      }
      if (!settings.enabled) return undefined;
      const route = resolveCompactionRoute(ctx.model, settings);
      if (route.kind === "native") {
        if (state?.turnModel && state.turnModel !== ctx.model) return;
        if (hasActiveCheckpointClaim(ctx.sessionManager.getBranch()))
          return handoff(ownerFor(ctx)).context(ctx, event.messages);
        return;
      }
      const checkpoint = activeCheckpoint(ctx);
      if (!checkpoint) return undefined;
      if (route.api !== checkpoint.details.api || route.profile !== checkpoint.details.profile) return undefined;
      const messages = projectSessionCheckpointContext(event.messages, ctx.sessionManager.getBranch(), checkpoint);
      if (!messages) return undefined;
      if (isCheckpointCompatible(checkpoint.details, ctx.model, settings)) return { messages };
      let summary = savedPlaintextCheckpoint(ctx.sessionManager.getBranch(), checkpoint);
      if (summary) return { messages: plaintextCheckpointMessages(messages, checkpoint, summary) };
      const owner = ownerFor(ctx);
      if (owner.controller.signal.aborted || ctx.signal?.aborted) return undefined;
      cancelOperation(ctx);
      const operation = new AbortController();
      owner.operation = operation;
      const signal = AbortSignal.any([owner.controller.signal, operation.signal, ...(ctx.signal ? [ctx.signal] : [])]);
      const model = ctx.model;
      const branchIsCurrent = captureCompactionBranch(ctx.sessionManager.getBranch());
      const systemPrompt = ctx.getSystemPrompt();
      const stillCurrent = () =>
        !signal.aborted &&
        owners.get(ctx.sessionManager) === owner &&
        owner.operation === operation &&
        owner.sessionId === ctx.sessionManager.getSessionId() &&
        ctx.model === model &&
        JSON.stringify(settingsRuntime.get().settings) === JSON.stringify(settings) &&
        ctx.getSystemPrompt() === systemPrompt &&
        branchIsCurrent(ctx.sessionManager.getBranch());
      let transferred = false;
      ctx.ui.setStatus(STATUS_KEY, "Transferring checkpoint through its issuing provider…");
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(), settings.requestTimeoutMs);
      try {
        if (settings.checkpointRecovery === "cancel") throw new Error("Checkpoint recovery is disabled");
        const marker = messages.find(
          (message) =>
            message.role === "user" &&
            Array.isArray(message.content) &&
            message.content.some(
              (part) => part.type === "text" && part.text === checkpointMarker(checkpoint.details.checkpointId),
            ),
        );
        if (!marker) throw new Error("The checkpoint marker is unavailable");
        const request = await checkpointIssuerRequest(
          ctx,
          checkpoint,
          [marker],
          settings,
          AbortSignal.any([signal, deadline.signal]),
          stillCurrent,
          options.fetch,
        );
        if (!stillCurrent()) return undefined;
        const result = await summarizeCheckpoint(request, {
          maxTokens: Math.min(request.model.maxTokens, settings.replacementTokenBudget),
        });
        if (!stillCurrent()) return undefined;
        summary = result.summary;
        pi.appendEntry(PLAINTEXT_CHECKPOINT_TYPE, {
          entryId: checkpoint.entry.id,
          checkpointId: checkpoint.details.checkpointId,
          summary,
        });
        transferred = true;
        if (ctx.hasUI)
          ctx.ui.notify(
            "Checkpoint transferred as a plaintext summary through its issuing provider. Encrypted state was not sent to the selected provider.",
            "info",
          );
        return { messages: plaintextCheckpointMessages(messages, checkpoint, summary) };
      } catch {
        if (stillCurrent()) {
          if (ctx.hasUI)
            ctx.ui.notify(
              "Checkpoint transfer could not complete; request stopped and history preserved. Switch back to the checkpoint's issuing provider and verify its authentication, or enable checkpoint summary recovery.",
              "warning",
            );
        }
        return undefined;
      } finally {
        clearTimeout(timer);
        if (
          !transferred &&
          owners.get(ctx.sessionManager) === owner &&
          owner.sessionId === ctx.sessionManager.getSessionId() &&
          (owner.operation === operation || owner.operation === undefined)
        )
          ctx.abort();
        if (owner.operation === operation) {
          owner.operation = undefined;
          ctx.ui.setStatus(STATUS_KEY, undefined);
        }
        operation.abort();
      }
    });

    pi.on("before_provider_request", (event, ctx) => {
      const owner = owners.get(ctx.sessionManager);
      if (owner?.run?.pending?.entryId) owner.run.pending = undefined;
      if (owner?.projectedHead && !owner.projectedHead.layout) {
        const head = owner.projectedHead;
        head.layout = observedPromptLayout(event.payload, head.text, ctx.model);
        if (!head.layout) owner.projectedHead = undefined;
      }
      if (!settingsRuntime.get().settings.enabled) return undefined;
      const settings = settingsRuntime.get().settings;
      const checkpoint = activeCheckpoint(ctx);
      if (!checkpoint) return undefined;
      const marker = checkpointMarker(checkpoint.details.checkpointId);
      if (!isCheckpointCompatible(checkpoint.details, ctx.model, settings)) {
        if (hasCheckpointMarker(event.payload, marker)) ctx.abort();
        return undefined;
      }
      if (!hasCheckpointMarker(event.payload, marker)) return undefined;
      return rewriteCheckpointMarker(event.payload, marker, checkpoint.details.replacementHistory);
    });

    pi.on("session_tree", (_event, ctx) => {
      owners.get(ctx.sessionManager)?.background?.onTree();
      cancelOperation(ctx);
      const owner = owners.get(ctx.sessionManager);
      if (owner) {
        clearRun(owner);
        owner.compressedImageModel = undefined;
      }
    });

    pi.on("model_select", (event, ctx) => {
      owners.get(ctx.sessionManager)?.background?.cancel();
      cancelOperation(ctx);
      const owner = owners.get(ctx.sessionManager);
      if (owner) {
        owner.run = undefined;
        owner.projectedHead = undefined;
        owner.compressedImageModel = undefined;
      }
      if (!settingsRuntime.get().settings.enabled) return;
      const settings = settingsRuntime.get().settings;
      const checkpoint = activeCheckpoint(ctx);
      if (!checkpoint || isCheckpointCompatible(checkpoint.details, event.model, settings)) return;
      const key = `${ctx.sessionManager.getSessionId()}:${event.model.provider}:${event.model.id}`;
      if (providerWarnings.has(key)) return;
      providerWarnings.add(key);
      if (ctx.hasUI) {
        const native = resolveCompactionRoute(event.model, settings).kind === "native";
        const guidance = allowsNativeRecovery(settingsRuntime.get())
          ? "On a verified native model, the next request or compaction uses a plaintext summary. Recovery may call the issuer and store the summary in the session."
          : "Only recent messages are available. To compact, explicitly select Summarize in /codex-compact, switch back to the issuer, or use /tree before the checkpoint.";
        ctx.ui.notify(
          native
            ? guidance
            : "The active Responses checkpoint cannot replay directly on this provider/API. For a compatible API/profile, the next request transfers it through its issuing provider as a plaintext summary; otherwise only the fallback marker and recent messages remain available.",
          "warning",
        );
      }
    });

    pi.on("session_shutdown", async (_event, ctx) => {
      const owner = owners.get(ctx.sessionManager) ?? ownerFor(ctx);
      owner.controller.abort();
      owner.background?.cancel();
      owner.rejected = new RejectedRoutes();
      owner.operation = undefined;
      clearRun(owner);
      providerWarnings.clear();
      ctx.ui.setStatus(STATUS_KEY, undefined);
      await settingsRuntime.flush();
    });
  };
}

export default createCodexCompactExtension();
