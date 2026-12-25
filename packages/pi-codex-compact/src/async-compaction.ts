import { createHash } from "node:crypto";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Api, Model, Provider, Usage } from "@earendil-works/pi-ai";
import {
  DEFAULT_COMPACTION_SETTINGS,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionBeforeCompactEvent,
  type SessionEntry,
  sessionEntryToContextMessages,
  shouldCompact,
  type TurnEndEvent,
} from "@earendil-works/pi-coding-agent";
import { createCheckpointDetails, fallbackSummary, hasActiveCheckpointClaim } from "./checkpoint.js";
import { asyncCheckpointCut } from "./checkpoint-projection.js";
import { waitForCompaction } from "./compaction-ownership.js";
import {
  activeTools,
  type CodexRequestState,
  projectedCurrentMessages,
  requestCheckpoint,
  resolveCompactionAuth,
} from "./compaction-request.js";
import { resolveCompactionRoute } from "./model-api.js";
import type { JsonObject } from "./protocol.js";
import { type RejectedRoutes, rejectionRouteKey } from "./rejection-state.js";
import type { CodexCompactSettingsRuntime } from "./settings.js";

interface Owner extends CodexRequestState {
  controller: AbortController;
  sessionId: string;
  rejected: RejectedRoutes;
}

interface Job {
  controller: AbortController;
  snapshotLeafId: string;
  length: number;
  prefix: string;
  identity: string;
  provider: Provider;
  head?: string;
  ready?: boolean;
  claimed?: boolean;
  authKey?: string;
  result: Promise<JsonObject[] | undefined>;
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function canSchedule(pi: ExtensionAPI, ctx: ExtensionContext, model: Model<Api>, threshold: number): boolean {
  const usage = ctx.getContextUsage();
  if (
    !usage ||
    usage.tokens === null ||
    !Number.isFinite(usage.tokens) ||
    !Number.isSafeInteger(usage.contextWindow) ||
    usage.contextWindow !== model.contextWindow ||
    usage.contextWindow <= 0 ||
    usage.tokens * 100 < usage.contextWindow * threshold
  )
    return false;
  const settings = pi.getSettings().compaction;
  const reserveTokens =
    settings?.modelOverrides?.[`${model.provider}/${model.id}`]?.reserveTokens ??
    settings?.reserveTokens ??
    DEFAULT_COMPACTION_SETTINGS.reserveTokens;
  return (
    settings?.enabled !== false &&
    Number.isSafeInteger(reserveTokens) &&
    reserveTokens >= 0 &&
    !shouldCompact(usage.tokens, usage.contextWindow, { ...DEFAULT_COMPACTION_SETTINGS, reserveTokens })
  );
}

function acceptsEndpoint(model: Model<Api>, endpoint: string): boolean {
  const base = model.baseUrl.replace(/\/+$/, "");
  if (model.api === "openai-codex-responses") {
    const codex = base.endsWith("/codex/responses")
      ? base
      : `${base.endsWith("/codex") ? base : `${base}/codex`}/responses`;
    return endpoint === codex;
  }
  return model.api === "openai-responses" && endpoint === `${base}/responses`;
}

function paired(messages: readonly AgentMessage[]): boolean {
  const pending = new Set<string>();
  for (const message of messages) {
    if (message.role === "toolResult") {
      if (!pending.delete(message.toolCallId)) return false;
    } else if (pending.size) {
      return false;
    } else if (message.role === "assistant") {
      if (message.stopReason === "error" || message.stopReason === "aborted") return false;
      for (const block of message.content) {
        if (block.type !== "toolCall") continue;
        if (!block.id || pending.has(block.id)) return false;
        pending.add(block.id);
      }
    }
  }
  return !pending.size;
}

function matchesPrefix(job: Job, branch: SessionEntry[]): boolean {
  if (branch[job.length - 1]?.id !== job.snapshotLeafId || digest(branch.slice(0, job.length)) !== job.prefix)
    return false;
  return branch
    .slice(job.length)
    .every(
      (entry) =>
        entry.type !== "compaction" &&
        entry.type !== "context_edit" &&
        entry.type !== "branch_summary" &&
        entry.type !== "model_change" &&
        entry.type !== "thinking_level_change" &&
        !(entry.type === "message" && entry.message.role === "system"),
    );
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  return waitForCompaction(work, signal).catch(() => undefined);
}

export class AsyncCompaction {
  private job?: Job;
  private attempted?: { generation: string; snapshotLeafId: string; length: number };

  constructor(
    private readonly pi: ExtensionAPI,
    private readonly runtime: CodexCompactSettingsRuntime,
    private readonly owner: Owner,
    private readonly fetch?: typeof globalThis.fetch,
  ) {}

  cancel(): void {
    this.job?.controller.abort();
    this.job = undefined;
  }

  private identity(ctx: ExtensionContext): string {
    return digest([
      this.runtime.get().settings,
      this.pi.getSettings().compaction,
      ctx.model,
      ctx.thinkingLevel,
      ctx.getSystemPrompt(),
      this.pi.getActiveTools(),
      activeTools(this.pi),
      this.owner.forcePrompt === true,
      this.owner.compressedImageModel,
    ]);
  }

  private valid(job: Job, ctx: ExtensionContext, entries: SessionEntry[]): boolean {
    return (
      !job.controller.signal.aborted &&
      !this.owner.controller.signal.aborted &&
      ctx.sessionManager.getSessionId() === this.owner.sessionId &&
      !!ctx.model &&
      ctx.modelRegistry.getProvider(ctx.model.provider) === job.provider &&
      this.identity(ctx) === job.identity &&
      (!this.owner.projectedHead?.layout || this.owner.projectedHead.text === job.head) &&
      matchesPrefix(job, entries)
    );
  }

  start(event: TurnEndEvent, ctx: ExtensionContext): void {
    const { pi, owner } = this;
    const settings = this.runtime.get().settings;
    const model = ctx.model;
    if (this.job) {
      if (
        this.job.identity === this.identity(ctx) &&
        (!owner.projectedHead?.layout || this.job.head === owner.projectedHead.text) &&
        ctx.sessionManager.getBranch()[this.job.length - 1]?.id === this.job.snapshotLeafId
      )
        return;
      this.cancel();
    }
    if (
      !model ||
      !settings.asyncCompaction ||
      !settings.enabled ||
      owner.controller.signal.aborted ||
      ctx.signal?.aborted ||
      event.outcome !== "completed" ||
      event.message.role !== "assistant" ||
      event.message.provider !== model.provider ||
      event.message.model !== model.id ||
      event.message.api !== model.api ||
      (model.api !== "openai-codex-responses" && model.api !== "openai-responses") ||
      event.entries.some((e) => e.type !== "custom") ||
      !pi.appendUsage ||
      (settings.asyncCompactionRootOnly && (process.env.PI_SUBAGENT_DEPTH ?? "0") !== "0")
    )
      return;
    const route = resolveCompactionRoute(model, settings);
    if (
      route.kind !== "remote" ||
      route.protocol !== "remote-v2" ||
      owner.rejected.isPaused(rejectionRouteKey(model, route)) ||
      !canSchedule(pi, ctx, model, settings.modelAsyncCompactThresholdPercent)
    )
      return;
    const provider = ctx.modelRegistry.getProvider(model.provider);
    const branch = ctx.sessionManager.getBranch();
    const snapshotLeafId = branch.at(-1)?.id;
    if (!provider || !snapshotLeafId) return;
    const ids = [event.messageEntryId, ...event.toolResultEntryIds];
    const tail = branch.filter((entry) => entry.type === "message").slice(-ids.length);
    if (ids.some((id, i) => tail[i]?.id !== id) || event.toolResultEntryIds.length !== event.toolResults.length) return;
    const identity = this.identity(ctx);
    const generation = digest([identity, branch.findLast((e) => e.type === "compaction")?.id]);
    if (
      this.attempted?.generation === generation &&
      branch[this.attempted.length - 1]?.id === this.attempted.snapshotLeafId
    )
      return;
    const entries = structuredClone(branch);
    const current = projectedCurrentMessages(entries, route);
    if ((hasActiveCheckpointClaim(entries) && current.prior?.provider !== model.provider) || !paired(current.messages))
      return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, owner.controller.signal]);
    const state = {
      forcePrompt: owner.forcePrompt,
      compressedImageModel: owner.compressedImageModel,
      projectedHead: owner.projectedHead?.layout ? owner.projectedHead : undefined,
    };
    const systemPrompt = ctx.getSystemPrompt();
    const thinkingLevel = ctx.thinkingLevel;
    const stillCurrent = () => !signal.aborted && this.valid(job, ctx, ctx.sessionManager.getBranch());
    let accounted = false;
    const onUsage = (usage: Usage) => {
      if (
        !usage ||
        !(
          usage.totalTokens ||
          usage.input ||
          usage.output ||
          usage.cacheRead ||
          usage.cacheWrite ||
          usage.cost?.total
        ) ||
        accounted ||
        owner.controller.signal.aborted ||
        ctx.sessionManager.getSessionId() !== owner.sessionId
      )
        return;
      accounted = true;
      pi.appendUsage({ kind: "codex-compact:async", provider: model.provider, model: model.id, usage });
    };
    const prepare = async () => {
      if (signal.aborted) return;
      const auth = await resolveCompactionAuth(ctx, model);
      if (!stillCurrent() || !auth.apiKey || (auth.baseUrl && auth.baseUrl !== model.baseUrl)) return;
      job.authKey = digest(auth);
      const { replacementHistory } = await requestCheckpoint({
        pi,
        entries,
        sessionId: owner.sessionId,
        provider,
        auth,
        model,
        route,
        current,
        systemPrompt,
        thinkingLevel,
        state,
        settings,
        rejected: owner.rejected,
        signal,
        stillCurrent,
        attempt: {},
        fetch: this.fetch,
        background: { onUsage, acceptsEndpoint: (url) => acceptsEndpoint(model, url) },
      });
      return replacementHistory;
    };
    const timer = setTimeout(() => controller.abort(), settings.requestTimeoutMs);
    timer.unref();
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    const job: Job = {
      controller,
      snapshotLeafId,
      identity,
      prefix: digest(entries),
      length: entries.length,
      provider,
      head: state.projectedHead?.text,
      result: untilAborted(Promise.resolve().then(prepare), signal).then((result) => {
        if (!job.claimed) clearTimeout(timer);
        job.ready = !!result;
        if (!result && this.job === job) this.cancel();
        return result;
      }),
    };
    this.job = job;
    this.attempted = { generation, snapshotLeafId, length: entries.length };
  }

  async take(event: SessionBeforeCompactEvent, ctx: ExtensionContext, signal: AbortSignal) {
    const job = this.job;
    if (!job || job.claimed) return;
    job.claimed = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (
        event.reason !== "threshold" ||
        event.willRetry ||
        !event.preparation.settings.enabled ||
        event.customInstructions !== undefined ||
        !this.valid(job, ctx, event.branchEntries)
      )
        return;
      const model = ctx.model;
      const { settings } = this.runtime.get();
      const route = resolveCompactionRoute(model, settings);
      if (!model || route.kind !== "remote" || route.protocol !== "remote-v2") return;
      if (job.ready) timer = setTimeout(() => job.controller.abort(), settings.requestTimeoutMs);
      const wait = AbortSignal.any([signal, job.controller.signal, this.owner.controller.signal]);
      const sameAccount = async () => digest(await resolveCompactionAuth(ctx, model)) === job.authKey;
      if (
        job.authKey &&
        !job.ready &&
        !(await untilAborted(Promise.race([sameAccount(), job.result.then(Boolean)]), wait))
      )
        return;
      const replacementHistory = await untilAborted(job.result, wait);
      if (
        !replacementHistory ||
        wait.aborted ||
        !(await untilAborted(sameAccount(), wait)) ||
        !this.valid(job, ctx, ctx.sessionManager.getBranch()) ||
        this.owner.rejected.isPaused(rejectionRouteKey(model, route))
      )
        return;
      const cut = asyncCheckpointCut(event.branchEntries, event.preparation.firstKeptEntryId, job.snapshotLeafId);
      if (!cut) return;
      const suffix = event.branchEntries.slice(job.length).flatMap(sessionEntryToContextMessages);
      if (!paired(suffix)) return;
      const size = Buffer.byteLength(
        JSON.stringify([replacementHistory, ctx.getSystemPrompt(), activeTools(this.pi), suffix]),
      );
      const { reserveTokens } = event.preparation.settings;
      if (
        !Number.isSafeInteger(reserveTokens) ||
        reserveTokens < 0 ||
        Math.ceil(size / 4) >= model.contextWindow - reserveTokens
      )
        return;
      const details = createCheckpointDetails({
        provider: model.provider,
        api: route.api,
        profile: route.profile,
        modelId: model.id,
        protocol: route.protocol,
        replacementHistory,
        keptMessages: cut.keptMessages,
        compactedThroughEntryId: cut.compactedThroughEntryId,
      });
      return {
        summary: fallbackSummary(details.checkpointId),
        firstKeptEntryId: cut.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
        details,
      };
    } finally {
      clearTimeout(timer);
      if (this.job === job) this.cancel();
    }
  }
}
