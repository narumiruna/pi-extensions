import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  contentText,
  getCurrentSystemMessage,
  getSystemMessageText,
  getToolStateChanges,
  type Message,
  PI_ATTRIBUTION,
} from "@earendil-works/pi-ai";
import {
  buildSessionProjection,
  type CompactionResult,
  compact,
  convertToLlm,
  type ExtensionAPI,
  type ExtensionContext,
  estimateTokens,
  type SessionBeforeCompactEvent,
  SettingsManager,
  VERSION,
} from "@earendil-works/pi-coding-agent";
import { projectedKeptMessages } from "./checkpoint-projection.js";
import { waitForCompaction } from "./compaction-ownership.js";
import { activeTools } from "./compaction-request.js";
import { MAX_COMPACTION_ITEM_BYTES } from "./protocol.js";

const CONTEXT_HEADROOM_TOKENS = 4096;
const REQUEST_OVERHEAD_BYTES = 4096;

function requestSize(messages: Message[]) {
  let imageBytes = 0;
  let imageTokens = 0;
  const visible = messages.map((message) => {
    if (message.role === "toolResult" || message.role === "user") {
      if (Array.isArray(message.content)) {
        for (const block of message.content) {
          if (block.type !== "image") continue;
          imageBytes += Buffer.byteLength(block.data);
          imageTokens += estimateTokens({ role: "user", content: [block], timestamp: 0 });
        }
      }
      if (message.role === "toolResult")
        return { ...message, details: undefined, nestedCalls: undefined, usage: undefined };
    }
    return message;
  });
  const bytes = Buffer.byteLength(JSON.stringify(visible));
  const tokens = Math.max(
    Math.ceil((bytes - imageBytes) / 3) + imageTokens,
    messages.reduce((sum, message) => sum + estimateTokens(message), 0),
  );
  return { bytes, tokens };
}

export async function nativeSummary(
  ctx: ExtensionContext,
  event: SessionBeforeCompactEvent,
  recovered: string,
  signal: AbortSignal,
  isCurrent: () => boolean,
  pi: ExtensionAPI,
): Promise<CompactionResult> {
  const checkCurrent = () => {
    signal.throwIfAborted();
    if (!isCurrent()) throw new Error("Native compaction ownership changed");
  };
  checkCurrent();
  const { model } = ctx;
  if (!model || !recovered.trim()) throw new Error("Missing native model or recovered summary");
  const { previousSummary: _, ...preparation } = event.preparation;
  const prefixOnly =
    preparation.isSplitTurn && preparation.turnPrefixMessages.length > 0 && !preparation.messagesToSummarize.length;
  const { reserveTokens } = preparation.settings;
  const window = ctx.getContextUsage()?.contextWindow ?? model.contextWindow;
  const maxBytes = model.inputLimits?.maxRequestBytes;
  if (
    ![model.contextWindow, window, model.maxTokens].every((n) => Number.isSafeInteger(n) && n > 0) ||
    !Number.isSafeInteger(reserveTokens) ||
    reserveTokens < 0 ||
    (maxBytes !== undefined && (!Number.isSafeInteger(maxBytes) || maxBytes <= 0))
  )
    throw new Error("Unknown native context budget");
  const budget = Math.min(model.contextWindow, window) - reserveTokens - CONTEXT_HEADROOM_TOKENS;
  const checkSize = (messages: Message[]) => {
    const { bytes, tokens } = requestSize(messages);
    if (!(tokens <= budget) || (maxBytes !== undefined && bytes + REQUEST_OVERHEAD_BYTES > maxBytes))
      throw new Error("Native compaction exceeds the target context budget");
  };

  const { branchEntries } = event;
  const kept = projectedKeptMessages(branchEntries, branchEntries.at(-1)?.id ?? null, preparation.firstKeptEntryId);
  const saved = getCurrentSystemMessage(buildSessionProjection(branchEntries).messages);
  const prompt = ctx.getSystemPrompt();
  const changes = getToolStateChanges(saved?.toolsAdded ?? [], activeTools(pi));
  const checkSummary = (summary: string) => {
    if (Buffer.byteLength(summary) > MAX_COMPACTION_ITEM_BYTES)
      throw new Error("Native summary exceeds the size limit");
    checkSize(
      convertToLlm([
        ...(saved ? [saved] : []),
        {
          role: "system",
          content: saved && getSystemMessageText(saved) === prompt ? "" : prompt,
          ...changes,
          timestamp: 0,
        },
        { role: "compactionSummary", summary, tokensBefore: preparation.tokensBefore, timestamp: 0 },
        ...kept,
      ]),
    );
  };
  checkSummary(recovered);

  const { retry, httpIdleTimeoutMs, websocketConnectTimeoutMs } = pi.getSettings();
  const settings = SettingsManager.inMemory({ retry, httpIdleTimeoutMs, websocketConnectTimeoutMs });
  const provider = settings.getProviderRetrySettings();
  const stream: StreamFn = async (target, context, options) => {
    checkCurrent();
    checkSize(context.messages);
    const response = ctx.modelRegistry.streamSimple(target, context, {
      ...options,
      ...provider,
      identity: { userAgent: "detailed", version: VERSION, client: "pi-coding-agent", attribution: PI_ATTRIBUTION },
      timeoutMs: provider.timeoutMs ?? (settings.getHttpIdleTimeoutMs() || 2_147_483_647),
      websocketConnectTimeoutMs: settings.getWebSocketConnectTimeoutMs(),
      transformHeaders(headers) {
        checkCurrent();
        return headers;
      },
    });
    const message = await response.result();
    checkCurrent();
    if (
      message.stopReason !== "error" &&
      (message.stopReason !== "stop" ||
        message.content.some((block) => block.type !== "text" && block.type !== "thinking") ||
        !contentText(message.content).trim())
    )
      throw new Error("Native compaction returned an incomplete summary");
    return response;
  };
  const result = await waitForCompaction(
    compact(
      prefixOnly ? { ...preparation, previousSummary: recovered } : preparation,
      model,
      undefined,
      undefined,
      event.customInstructions,
      signal,
      ctx.thinkingLevel,
      stream,
      undefined,
      settings.getRetrySettings(),
    ),
    signal,
  );
  checkCurrent();
  const prefix = `${recovered}\n\n`;
  const summary = prefixOnly ? result.summary : prefix + result.summary;
  if (!summary.startsWith(prefix)) throw new Error("Native compaction dropped the previous summary");
  checkSummary(summary);
  return { ...result, summary };
}
