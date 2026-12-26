import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  buildSessionContext,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";
import { checkpointMarker, latestCheckpoint } from "./checkpoint.js";
import {
  checkpointIssuerRequest,
  PLAINTEXT_CHECKPOINT_TYPE,
  plaintextCheckpointMessages,
  savedPlaintextCheckpoint,
} from "./checkpoint-portability.js";
import { projectedKeptMessages, projectSessionCheckpointContext } from "./checkpoint-projection.js";
import { CheckpointUnavailableError, summarizeCheckpoint } from "./checkpoint-recovery.js";
import { captureCompactionBranch, waitForCompaction } from "./compaction-ownership.js";
import { activeTools } from "./compaction-request.js";
import { nativeSummary } from "./native-summary.js";
import { allowsNativeRecovery, type CodexCompactSettingsRuntime } from "./settings.js";

type Checkpoint = NonNullable<ReturnType<typeof latestCheckpoint>>;
type Outage = { sameIssuer: () => boolean };
type Recovery = string | Outage;

export interface NativeHandoffOwner {
  controller: AbortController;
  nativeLossOffered?: boolean;
  nativeCache?: { key: string; target: NonNullable<ReturnType<typeof verifiedTarget>> };
}

function safeText(checkpoint: Checkpoint, summary: string) {
  return (
    !summary.includes(checkpointMarker(checkpoint.details.checkpointId)) &&
    !checkpoint.details.replacementHistory.some(
      ({ encrypted_content }) =>
        typeof encrypted_content === "string" && encrypted_content && summary.includes(encrypted_content),
    )
  );
}

function verifiedTarget(ctx: ExtensionContext) {
  const model = ctx.model;
  if (
    !model?.api ||
    model.api === "pi-virtual" ||
    !model.id ||
    !model.provider ||
    !model.baseUrl ||
    !Number.isSafeInteger(model.contextWindow) ||
    model.contextWindow <= 0 ||
    !Number.isSafeInteger(model.maxTokens) ||
    model.maxTokens <= 0
  )
    return;
  const registered = ctx.modelRegistry.find(model.provider, model.id);
  const provider = ctx.modelRegistry.getProvider(model.provider);
  if (
    registered?.provider === model.provider &&
    registered.id === model.id &&
    registered.api === model.api &&
    registered.baseUrl === model.baseUrl &&
    provider?.id === model.provider &&
    typeof provider.streamSimple === "function" &&
    typeof ctx.modelRegistry.streamSimple === "function"
  )
    return provider;
}

function cacheKey(ctx: ExtensionContext, checkpoint: Checkpoint, summary: string) {
  return createHash("sha256")
    .update(
      JSON.stringify([
        ctx.sessionManager.getSessionId(),
        ctx.model,
        checkpoint.entry.id,
        checkpoint.details.checkpointId,
        summary,
      ]),
    )
    .digest("hex");
}

export function stopNativeCacheWarm(ctx: ExtensionContext, owner: NativeHandoffOwner | undefined, authorized: boolean) {
  const entries = ctx.sessionManager.getBranch();
  const checkpoint = latestCheckpoint(entries);
  if (!checkpoint) return false;
  const summary = savedPlaintextCheckpoint(entries, checkpoint);
  if (!summary) return !!owner?.nativeCache;
  return (
    !authorized ||
    !owner?.nativeCache ||
    owner.controller.signal.aborted ||
    owner.nativeCache.target !== verifiedTarget(ctx) ||
    owner.nativeCache.key !== cacheKey(ctx, checkpoint, summary)
  );
}

function verifiedPreparation(event: SessionBeforeCompactEvent, messages: AgentMessage[], checkpoint: Checkpoint) {
  const { branchEntries, preparation } = event;
  const hasPrefix = preparation.turnPrefixMessages.length > 0;
  const kept = projectedKeptMessages(branchEntries, branchEntries.at(-1)?.id ?? null, preparation.firstKeptEntryId);
  return (
    preparation.previousSummary === checkpoint.entry.summary &&
    preparation.firstKeptEntryId !== checkpoint.entry.id &&
    Number.isSafeInteger(preparation.settings.reserveTokens) &&
    preparation.settings.reserveTokens >= 0 &&
    preparation.isSplitTurn === hasPrefix &&
    preparation.messagesToSummarize.length + preparation.turnPrefixMessages.length > 0 &&
    isDeepStrictEqual(
      [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages, ...kept],
      messages.filter((m) => m.role !== "compactionSummary" && m.role !== "system"),
    )
  );
}

async function withTimeout<T>(signal: AbortSignal, ms: number, work: (signal: AbortSignal) => Promise<T>) {
  const deadline = new AbortController();
  const combined = AbortSignal.any([signal, deadline.signal]);
  const timer = setTimeout(() => deadline.abort(), ms);
  try {
    return await waitForCompaction(work(combined), combined);
  } finally {
    clearTimeout(timer);
    deadline.abort();
  }
}

export class NativeHandoff {
  private readonly controller = new AbortController();
  private pending?: { key: string; result: Promise<Recovery> };
  private failed?: { key: string; outage?: Outage };
  private compacting = false;

  constructor(
    private readonly pi: ExtensionAPI,
    private readonly runtime: CodexCompactSettingsRuntime,
    private readonly owner: NativeHandoffOwner,
    private readonly fetch?: typeof globalThis.fetch,
  ) {}

  cancel() {
    this.controller.abort();
  }

  private async recover(
    ctx: ExtensionContext,
    checkpoint: Checkpoint,
    marker: AgentMessage,
    signal: AbortSignal,
    current: () => boolean,
  ): Promise<Recovery> {
    const { settings } = this.runtime.get();
    const { provider, modelId, checkpointId } = checkpoint.details;
    const issuer = ctx.modelRegistry.getProvider(provider);
    const issuerModel = ctx.modelRegistry.find(provider, modelId);
    if (
      !issuer ||
      issuer.id !== provider ||
      issuerModel?.provider !== provider ||
      issuerModel.id !== modelId ||
      !issuerModel.baseUrl ||
      !Number.isSafeInteger(issuerModel.maxTokens) ||
      issuerModel.maxTokens <= 0
    )
      throw new Error("Unverified checkpoint issuer");
    const issuerIdentity = JSON.stringify(issuerModel);
    const sameIssuer = () =>
      issuer === ctx.modelRegistry.getProvider(provider) &&
      issuerIdentity === JSON.stringify(ctx.modelRegistry.find(provider, modelId));
    const owned = () => !signal.aborted && current() && sameIssuer();
    const request = await checkpointIssuerRequest(
      ctx,
      checkpoint,
      [marker],
      settings,
      signal,
      owned,
      this.fetch,
      "native-handoff",
    );
    if (!owned()) throw new Error("Checkpoint ownership changed");
    const entryId = checkpoint.entry.id;
    let result: Awaited<ReturnType<typeof summarizeCheckpoint>>;
    try {
      result = await summarizeCheckpoint(request, {
        maxTokens: Math.min(request.model.maxTokens, settings.replacementTokenBudget),
      });
    } catch (error) {
      if (!(error instanceof CheckpointUnavailableError) || !owned()) throw error;
      return { sameIssuer };
    }
    const { summary, usage } = result;
    const secrets = Object.values({ ...request.headers, ...request.env });
    if (
      !owned() ||
      !safeText(checkpoint, summary) ||
      (request.apiKey && summary.includes(request.apiKey)) ||
      secrets.some((value) => typeof value === "string" && value.length >= 8 && summary.includes(value))
    )
      throw new Error("Unsafe checkpoint recovery");
    this.pi.appendEntry(PLAINTEXT_CHECKPOINT_TYPE, { entryId, checkpointId, summary });
    this.pi.appendUsage?.({ kind: "codex-compact:recovery", provider, model: modelId, usage });
    return summary;
  }

  private async resolve(ctx: ExtensionContext, messages: AgentMessage[], event?: SessionBeforeCompactEvent) {
    const state = this.runtime.get();
    if (!allowsNativeRecovery(state)) return;
    const target = verifiedTarget(ctx);
    if (!target) return;
    const entries = event?.branchEntries ?? ctx.sessionManager.getBranch();
    const checkpoint = latestCheckpoint(entries);
    if (!checkpoint || (event && !verifiedPreparation(event, messages, checkpoint))) return;
    const projected = projectSessionCheckpointContext(messages, entries, checkpoint);
    if (!projected) return;
    const { checkpointId } = checkpoint.details;
    const token = checkpointMarker(checkpointId);
    const markers = projected.filter(
      (m) =>
        m.role === "user" &&
        Array.isArray(m.content) &&
        m.content.length === 1 &&
        m.content[0].type === "text" &&
        m.content[0].text === token,
    );
    if (markers.length !== 1) return;
    const signal = AbortSignal.any([
      this.owner.controller.signal,
      this.controller.signal,
      ...(ctx.signal ? [ctx.signal] : []),
      ...(event ? [event.signal] : []),
    ]);
    const branch = captureCompactionBranch(entries);
    const identity = () =>
      JSON.stringify([
        ctx.sessionManager.getSessionId(),
        ctx.model,
        ctx.thinkingLevel,
        this.runtime.get().settings,
        ctx.getSystemPrompt(),
        this.pi.getActiveTools(),
        activeTools(this.pi),
      ]);
    const initial = identity();
    const current = () =>
      !signal.aborted &&
      allowsNativeRecovery(this.runtime.get()) &&
      verifiedTarget(ctx) === target &&
      identity() === initial &&
      branch(ctx.sessionManager.getBranch());
    if (!current()) return;
    const timeout = state.settings.requestTimeoutMs;
    let summary: Recovery | undefined = savedPlaintextCheckpoint(ctx.sessionManager.getBranch(), checkpoint);
    if (summary !== undefined) {
      if (!safeText(checkpoint, summary)) return;
    } else {
      if (event?.reason === "manual") {
        this.failed = undefined;
        this.owner.nativeLossOffered = false;
      } else if (this.owner.nativeLossOffered) return;
      const key = createHash("sha256")
        .update(JSON.stringify([checkpoint.entry, ctx.model, state.settings]))
        .digest("hex");
      if (this.failed?.key === key) {
        if (!this.failed.outage?.sameIssuer()) return;
        summary = this.failed.outage;
      } else {
        this.pending ??= {
          key,
          result: withTimeout(signal, timeout, (timed) => this.recover(ctx, checkpoint, markers[0], timed, current))
            .then(
              (result) => {
                if (typeof result !== "string") this.failed = { key, outage: result };
                return result;
              },
              (error) => {
                if (current()) this.failed = { key };
                throw error;
              },
            )
            .finally(() => {
              this.pending = undefined;
            }),
        };
        if (this.pending.key !== key) return;
        summary = await waitForCompaction(this.pending.result, signal);
      }
    }
    if (!current()) return;
    return { summary, projected, checkpoint, current, signal, timeout, target };
  }

  async context(ctx: ExtensionContext, messages: AgentMessage[]) {
    const result = await this.resolve(ctx, messages).catch(() => undefined);
    if (!result || typeof result.summary !== "string" || !result.current()) return;
    this.owner.nativeCache = { key: cacheKey(ctx, result.checkpoint, result.summary), target: result.target };
    return { messages: plaintextCheckpointMessages(result.projected, result.checkpoint, result.summary) };
  }

  async compact(ctx: ExtensionContext, event: SessionBeforeCompactEvent) {
    const cancel = { cancel: true };
    const canNotify = () =>
      ctx.hasUI && !event.signal.aborted && !this.controller.signal.aborted && !this.owner.controller.signal.aborted;
    if (this.compacting) return cancel;
    this.compacting = true;
    try {
      const messages = buildSessionContext(event.branchEntries).messages;
      const result = await this.resolve(ctx, messages, event);
      if (!result) {
        if (canNotify())
          ctx.ui.notify(
            "Compaction cancelled. Check recovery settings and the selected model, switch back to the issuer, or use /tree before the checkpoint.",
            "warning",
          );
        return cancel;
      }
      const { signal, current, summary, timeout } = result;
      if (!current()) return cancel;
      if (typeof summary !== "string") {
        if (!summary.sameIssuer() || this.owner.nativeLossOffered || !ctx.hasUI || ctx.mode !== "tui") return cancel;
        const noRecovery = () => !savedPlaintextCheckpoint(ctx.sessionManager.getBranch(), result.checkpoint);
        if (!noRecovery()) return cancel;
        if (event.reason !== "manual") this.owner.nativeLossOffered = true;
        const accept = "Compact visible messages only";
        const choice = await waitForCompaction(
          ctx.ui.select(
            "Checkpoint issuer unavailable. If you compact only visible messages, older history will not return automatically.",
            ["Cancel and keep the checkpoint", accept],
            { signal, blockedKind: "permission" },
          ),
          signal,
        );
        return choice === accept && current() && summary.sameIssuer() && noRecovery() ? undefined : cancel;
      }
      const compaction = await withTimeout(signal, timeout, (timed) =>
        nativeSummary(ctx, event, summary, timed, () => !timed.aborted && current(), this.pi),
      );
      return current() ? { compaction } : cancel;
    } catch {
      if (canNotify())
        ctx.ui.notify(
          "Native handoff failed or exceeded the context budget. Checkpoint preserved; switch back to the issuer or use /tree before the checkpoint.",
          "warning",
        );
      return cancel;
    } finally {
      if (event.reason === "manual") this.failed = undefined;
      this.compacting = false;
    }
  }
}
