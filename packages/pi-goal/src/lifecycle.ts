import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { currentTokenTotal } from "./accounting.js";
import { SUMMARY_MESSAGE } from "./completion-summary.js";
import { ContinuationGuard } from "./continuation.js";
import { notifyTerminal } from "./errors.js";
import {
  GOAL_CONTRACT_MESSAGE_TYPE,
  isGoalContextContract,
  reconcileGoalContextContract,
  reconcileInactiveGoalContextContract,
} from "./goal-contract.js";
import { type ActiveGoal, loadGoalStateFromSession } from "./persistence.js";
import type { GoalRunController } from "./run-protocol.js";
import {
  type AssistantMessageLike,
  abortCurrentTurn,
  blocksStaleGoalToolCalls,
  CONTINUATION_MESSAGE,
  findFinalAssistantMessage,
  type GoalRuntime,
  incrementGoal,
  isGoalContextOverflow,
  isRetryableGoalInterruption,
  isUsageLimitedGoalInterruption,
  resetGoalSafetyEpoch,
  STATUS_KEY,
  type StatusContext,
  transitionGoal,
  truncateNotification,
} from "./runtime.js";
import { hasAssistantToolCall } from "./safety.js";
import { DEFAULT_GOAL_SETTINGS, readGoalSettings } from "./settings.js";
import { mixedWaitCallIds } from "./tool-policy.js";
import { usageLimitScope } from "./usage-limit-recovery.js";

interface GoalLifecycleOptions {
  settingsPath?: string;
}

export function registerGoalLifecycle(
  pi: ExtensionAPI,
  runtime: GoalRuntime,
  runController: GoalRunController,
  options: GoalLifecycleOptions = {},
) {
  // Pi invalidates this module's ExtensionContext when the session is replaced
  // or reloaded, but detached prompts and queued emits can still invoke these
  // handlers afterward. After session_shutdown every ctx getter throws a stale
  // context error, so late handlers must return before touching ctx. The flag
  // starts true so handlers keep working on runners where session_start was
  // never emitted (for example late extension loading).
  let sessionActive = true;
  const report = runtime.completionSummary;
  const continuation = new ContinuationGuard(runtime);
  let mixedWaitCalls: Set<string> | undefined;
  let endedGoalRun: { goalId: string; aborted: boolean } | undefined;
  pi.on("session_start", async (_event, ctx) => {
    runtime.editorHandoff.retired = true;
    runtime.editorHandoff = {};
    sessionActive = true;
    continuation.reset(ctx);
    report.reset();
    mixedWaitCalls = undefined;
    runtime.pendingLengthRecovery = undefined;
    endedGoalRun = undefined;
    runtime.bindWorkflowSession(ctx.sessionManager);
    runtime.replaceMenuSession();
    runtime.clearCompletionStatusTimer();
    runtime.clearContinuationTracking();
    runtime.clearGoalWaitTimer();
    runtime.clearPendingGoalPrompts();
    runtime.clearAgentRun();
    runtime.guardAbortGoalId = undefined;
    runtime.clearGoalRecovery();
    runtime.clearBudgetWrapUp();
    runtime.clearStaleGoalToolCallBlock();
    runtime.clearTerminalDetails();
    const settingsResult = readGoalSettings(options.settingsPath);
    const loaded = loadGoalStateFromSession(ctx);
    runtime.settings = settingsResult.kind === "loaded" ? settingsResult.settings : DEFAULT_GOAL_SETTINGS;
    runtime.settingsLoadIssue = settingsResult.kind === "invalid" ? settingsResult : undefined;
    runtime.activeGoal = undefined;
    runController.bindSession(ctx);

    if (settingsResult.kind === "invalid") {
      notifyTerminal(ctx.ui, `pi-goal settings ignored: ${settingsResult.reason}. Using default settings.`, "warning");
    }

    if (loaded.goal?.status === "active") {
      if (!runtime.acquireWorkflow()) {
        runtime.activeGoal = transitionGoal(loaded.goal, "paused");
        runtime.persistGoal(runtime.activeGoal);
        runtime.ensureInactiveGoalContextContract(ctx);
        runtime.updateStatus(ctx, runtime.activeGoal);
        notifyTerminal(
          ctx.ui,
          "Goal was paused during restore because another workflow is active in this session. Resume it after the other workflow ends.",
          "warning",
        );
        return;
      }
      runtime.activeGoal = loaded.goal;
      if (runtime.activeGoal.safetyResetPending) {
        // Resume/edit activation is persisted before its owned prompt starts. A
        // reload must commit that promised reset before enforcing the old limits.
        runtime.activeGoal = resetGoalSafetyEpoch(runtime.activeGoal);
      }
      runtime.recordGoalUsage(runtime.activeGoal, ctx);
      if (runtime.limitActiveGoalForBudget(ctx, false)) return;
      if (runtime.enforceAutomaticTurnLimit(ctx, false) || runtime.enforceNoProgressLimit(ctx)) {
        return;
      }
      if (!runtime.goalToolsAvailable()) {
        runtime.pauseGoalForUnavailableTools(ctx, false);
        return;
      }
      runtime.persistGoal(runtime.activeGoal);
      if (!runtime.ownsWorkflow(runtime.activeGoal)) return;
      const restoredGoalId = runtime.activeGoal.id;
      runtime.ensureGoalContextContract(ctx, runtime.activeGoal);
      if (
        runtime.activeGoal?.id !== restoredGoalId ||
        runtime.activeGoal.status !== "active" ||
        !runtime.ownsWorkflow(runtime.activeGoal)
      ) {
        return;
      }
      runtime.updateStatus(ctx, runtime.activeGoal);
      runtime.restoreGoalWaitTimer(ctx);
      return;
    }

    runtime.activeGoal = loaded.goal;
    if (runtime.activeGoal) {
      runtime.persistGoal(runtime.activeGoal);
      runtime.ensureInactiveGoalContextContract(ctx);
      runtime.updateStatus(ctx, runtime.activeGoal);
    } else {
      runtime.ensureInactiveGoalContextContract(ctx);
      ctx.ui.setStatus(STATUS_KEY, undefined);
    }
  });

  pi.on("session_shutdown", (event, ctx) => {
    if (event.reason === "quit") runtime.editorHandoff.retired = true;
    sessionActive = false;
    report.reset();
    mixedWaitCalls = undefined;
    runtime.pendingLengthRecovery = undefined;
    endedGoalRun = undefined;
    const shutdownSession = ctx.sessionManager;
    runController.unbindSession();
    runtime.closeMenuSession();
    runtime.clearGoalWaitTimer();
    if (runtime.activeGoal) {
      if (runtime.activeGoal.status === "active") {
        runtime.recordGoalUsage(runtime.activeGoal, ctx, false);
      }
      runtime.persistGoal(runtime.activeGoal);
    }
    runtime.clearContinuationTracking();
    runtime.clearPendingGoalPrompts();
    runtime.clearAgentRun();
    runtime.guardAbortGoalId = undefined;
    runtime.clearGoalRecovery();
    runtime.clearBudgetWrapUp();
    runtime.clearStaleGoalToolCallBlock();
    runtime.activeGoal = undefined;
    ctx.ui.setStatus(STATUS_KEY, undefined);
    runtime.clearCompletionStatusTimer();
    runtime.clearTerminalDetails();
    runtime.releaseWorkflow();
    runtime.unbindWorkflowSession(shutdownSession);
    return runtime.editorHandoff.pending;
  });

  pi.on("model_select", (_event, ctx) => {
    if (sessionActive) runtime.usageLimitRecovery.modelChanged(ctx);
  });

  pi.on("session_before_compact", (event, ctx) => {
    if (!sessionActive) return;
    if (runtime.activeGoal?.status === "budget_limited") {
      if ((event as { willRetry?: boolean }).willRetry === true) return { cancel: true as const };
      return;
    }
    if (runtime.activeGoal?.status !== "active" || !runtime.ownsWorkflow(runtime.activeGoal)) {
      return;
    }
    if (!runtime.recordGoalUsage(runtime.activeGoal, ctx)) return;
    if (event.willRetry === true) claimCompactionRecovery(runtime.activeGoal.id);
    runtime.cancelContinuationWork();
    runtime.persistGoal(runtime.activeGoal);
    runtime.updateStatus(ctx, runtime.activeGoal);
    if (runtime.limitActiveGoalForBudget(ctx, false)) return { cancel: true as const };
  });

  pi.on("session_compact_failed", (event) => {
    if (!sessionActive) return;
    if (event.aborted) report.cancelPending();
    if (!runtime.ownsWorkflow() || !runtime.activeGoal) return;
    // A repeated length failure ends recovery without another before_compact.
    if (event.reason === "overflow") claimCompactionRecovery(runtime.activeGoal.id);
    // Native compaction-only cancellation does not set agent_settled.aborted.
    // An independent manual compaction has no ended run and cannot pause a Goal.
    if (event.aborted && endedGoalRun?.goalId === runtime.activeGoal.id) endedGoalRun.aborted = true;
  });

  pi.on("session_compact", async (event, ctx) => {
    if (!sessionActive) return;
    if (runtime.activeGoal?.status !== "active" || !runtime.ownsWorkflow(runtime.activeGoal)) {
      runtime.clearGoalRecovery();
      runtime.ensureInactiveGoalContextContract(ctx);
      return;
    }

    const restoredState = loadGoalStateFromSession(ctx);
    if (restoredState.goal?.id === runtime.activeGoal.id) {
      runtime.activeGoal = restoredState.goal;
    }
    const usageRecorded = runtime.recordGoalUsage(runtime.activeGoal, ctx);
    if (usageRecorded) {
      runtime.persistGoal(runtime.activeGoal);
      runtime.updateStatus(ctx, runtime.activeGoal);
    }
    if (runtime.limitActiveGoalForBudget(ctx, false)) return;
    const compactedGoalId = runtime.activeGoal.id;
    runtime.ensureGoalContextContract(ctx, runtime.activeGoal);
    if (
      runtime.activeGoal?.id !== compactedGoalId ||
      runtime.activeGoal.status !== "active" ||
      !runtime.ownsWorkflow(runtime.activeGoal)
    ) {
      return;
    }
    if (!usageRecorded) return;

    const wasPiRetry = runtime.isPiOwnedCompactionRetry(event, runtime.activeGoal.id);
    // Threshold compaction can follow a provider error without retrying it.
    // Keep that error pending so settlement waits instead of sending a new turn.
    if (wasPiRetry || runtime.hasActiveGoalRecovery()) return;
    runtime.clearGoalRecoveryForGoal(runtime.activeGoal.id);
    runtime.requestContinuation(runtime.activeGoal);
    runtime.scheduleContinuationDispatch(ctx, runtime.activeGoal.id);
  });

  pi.on("input", (event, ctx) => {
    if (!sessionActive) return;
    report.cancelPending();
    if (event.source === "extension") {
      if (runtime.consumeCancelledGoalPrompt(event.text) || runtime.consumeStaleOwnedGoalPrompt(event.text)) {
        return { action: "handled" as const };
      }
      // Streaming input is queued before its model work starts. Keep owned
      // markers pending for message_start, and track non-goal delivery mode so a
      // steer cannot consume a later follow-up's cleanup protection.
      if (runtime.hasOwnedPromptBoundary(event.text)) return;
      runtime.supersedeOwnedInputCollision(event.text);
      if (runtime.activeGoal?.waiting) runtime.clearGoalWait(ctx, runtime.activeGoal.id);
      if (event.streamingBehavior === "steer" || event.streamingBehavior === "followUp") {
        runtime.noteQueuedNonGoalInput(event.text, event.streamingBehavior);
      }
      runtime.pendingLengthRecovery = undefined;
      runtime.clearGoalRecovery();
      return;
    }
    if (/^\/goal(?:\s|$)/u.test(event.text.trimStart())) return;
    if (runtime.activeGoal?.waiting) runtime.clearGoalWait(ctx, runtime.activeGoal.id);
    if (event.streamingBehavior === "followUp") {
      runtime.noteQueuedNonGoalInput(event.text, "followUp", true);
      return;
    }
    runtime.clearGoalRecovery();
    runtime.clearBudgetWrapUp();
    runtime.clearStaleGoalToolCallBlock();
    if (event.streamingBehavior === "steer") {
      runtime.noteQueuedNonGoalInput(event.text, "steer", true);
      return;
    }
    runtime.resetActiveSafetyEpoch(ctx);
  });

  pi.on("message_start", (event, ctx) => {
    if (!sessionActive) return;
    const message = event.message;
    if (message.role === "user") {
      report.reset();
      if (continuation.awaitingContext) {
        continuation.supersede();
        beginNonGoalFollowUp(ctx, false);
      }
    }
    if (
      message.role === "assistant" &&
      runtime.activeGoal?.status === "paused" &&
      runtime.guardAbortGoalId === runtime.activeGoal.id
    ) {
      abortCurrentTurn(ctx);
      return;
    }
    if (message.role === "custom") {
      if (message.customType === GOAL_CONTRACT_MESSAGE_TYPE) return;
      if (message.customType === CONTINUATION_MESSAGE) {
        continuation.start(message, ctx);
        return;
      }
      if (continuation.awaitingContext) return;
      if (message.customType === SUMMARY_MESSAGE) {
        runtime.beginAgentRun(null, undefined);
        report.start(message, !runtime.activeGoal && runtime.settings.completionSummary.enabled);
        return;
      }
      if (report.stale || (report.running && !report.running.lastTurn)) return;
      report.reset();
      if (runtime.isActiveBudgetWrapUpMessage(message)) return;
      runtime.cancelContinuationWork();
      if (runtime.activeGoal?.waiting) runtime.clearGoalWait(ctx, runtime.activeGoal.id);
      if (runtime.guardAbortGoalId === runtime.activeGoal?.id) {
        runtime.guardAbortGoalId = undefined;
      }
      beginNonGoalFollowUp(ctx, false);
      return;
    }
    if (message.role !== "user") return;
    const prompt = Array.isArray(message.content)
      ? message.content
          .filter((part) => part && typeof part === "object" && Reflect.get(part, "type") === "text")
          .map((part) => Reflect.get(part as object, "text"))
          .filter((text): text is string => typeof text === "string")
          .join("\n")
      : typeof message.content === "string"
        ? message.content
        : "";
    const ownedPrompt = runtime.consumeOwnedGoalPrompt(prompt);
    if (!ownedPrompt) {
      beginQueuedInput(ctx, prompt, !runtime.hasOwnedPromptBoundary(prompt));
      return;
    }
    if (runtime.activeGoal?.id !== ownedPrompt.goalId || !runtime.ownsWorkflow(runtime.activeGoal)) {
      return;
    }
    if (runtime.agentRunGoalId !== undefined && runtime.agentRunGoalId !== ownedPrompt.goalId) {
      runtime.activeGoal.baselineTokens = Math.max(0, currentTokenTotal(ctx) - runtime.activeGoal.tokensUsed);
    }
    runtime.beginAgentRun(ownedPrompt.goalId, "manual");
    if (ownedPrompt.resetSafetyEpoch) {
      runtime.activeGoal = resetGoalSafetyEpoch(runtime.activeGoal);
    }
    runtime.persistGoal(runtime.activeGoal);
    runtime.updateStatus(ctx, runtime.activeGoal);
  });

  pi.on("context", (event, ctx) => {
    if (!sessionActive) return;
    continuation.admit(event, ctx);
    if (report.stale || report.running?.lastTurn === "tools") abortCurrentTurn(ctx);
    const rejected = continuation.rejectedIndexes(event.messages, ctx);
    const keptMessages = event.messages.filter(
      (message, index) =>
        !rejected.has(index) && report.keepMessage(message) && runtime.keepBudgetWrapUpMessage(message),
    );
    const hasGoalContractHistory =
      keptMessages.some(isGoalContextContract) || runtime.hasGoalContextContractHistory(ctx);
    const messages =
      runtime.activeGoal?.status === "active" && runtime.ownsWorkflow(runtime.activeGoal)
        ? reconcileGoalContextContract(keptMessages, runtime.activeGoal)
        : hasGoalContractHistory
          ? reconcileInactiveGoalContextContract(keptMessages)
          : keptMessages;
    if (runtime.activeGoal?.status === "paused" && runtime.guardAbortGoalId === runtime.activeGoal.id) {
      // A current custom follow-up clears the guard at message_start. Otherwise,
      // context transformation aborts before the provider adapter receives the signal.
      abortCurrentTurn(ctx);
    }
    if (messages !== keptMessages || keptMessages.length !== event.messages.length) {
      return { messages: messages as typeof event.messages };
    }
  });

  pi.on("tool_call", (event, ctx) => {
    if (!sessionActive) return;
    if (report.running) {
      return { block: true, terminate: true, reason: "Goal completion reports cannot run tools." };
    }
    runtime.markAgentToolAttempted();
    if (runtime.ownsWorkflow()) {
      if (runtime.activeGoal?.waiting) {
        return { block: true, terminate: true, reason: "Goal is waiting for an external wake-up." };
      }
      mixedWaitCalls ??= mixedWaitCallIds(ctx.sessionManager);
      if (mixedWaitCalls.has(event.toolCallId)) {
        return { block: true, reason: "Call goal_wait alone. The entire batch was rejected; no tools ran." };
      }
    }
    if (
      runtime.activeGoal?.status === "budget_limited" &&
      runtime.budgetWrapUp?.goalId === runtime.activeGoal.id &&
      event.toolName !== "goal_complete"
    ) {
      // A blocked tool result would normally trigger another model call. Abort the
      // wrap-up instead so a tool-seeking model cannot create an unbounded loop.
      abortCurrentTurn(ctx);
      return {
        block: true,
        reason: "Goal token budget is exhausted; only goal_complete is allowed during wrap-up.",
      };
    }
    if (hasVerificationPauseGuard()) {
      return { block: true, terminate: true, reason: "Blocked stale goal tool call after verification failed." };
    }
    if (!runtime.staleGoalToolCallsBlocked) return;
    if (!runtime.activeGoal || !blocksStaleGoalToolCalls(runtime.activeGoal.status)) {
      runtime.clearStaleGoalToolCallBlock();
      return;
    }
    // A blocked tool result would normally trigger another model call. Abort the
    // current turn so a tool-seeking model cannot create an unbounded loop that
    // burns provider quota while the goal is stopped.
    abortCurrentTurn(ctx);
    return {
      block: true,
      reason: "Blocked stale goal tool call after the goal stopped or was interrupted.",
    };
  });

  pi.on("tool_execution_end", (_event, ctx) => {
    if (!sessionActive) return;
    if (
      runtime.activeGoal?.status === "budget_limited" &&
      runtime.budgetWrapUp?.goalId === runtime.activeGoal.id &&
      !runtime.budgetWrapUp.delivered
    ) {
      runtime.queueBudgetWrapUp(ctx, runtime.activeGoal);
      return;
    }
    if (runtime.activeGoal?.status !== "active" || !runtime.ownsWorkflow(runtime.activeGoal)) {
      return;
    }

    // AgentSession persists assistant message_end before tool execution events,
    // so the completed assistant call's usage is authoritative at this boundary.
    if (!runtime.recordGoalUsage(runtime.activeGoal, ctx)) return;
    runtime.persistGoal(runtime.activeGoal);
    runtime.updateStatus(ctx, runtime.activeGoal);
    if (runtime.limitActiveGoalForBudget(ctx, true)) return;
    if (!runtime.goalToolsAvailable()) runtime.pauseGoalForUnavailableTools(ctx);
  });

  pi.on("before_agent_start", (event, ctx) => {
    if (!sessionActive) return;
    if (event.messageType === "custom") {
      if (continuation.delivery(event.message, ctx)) return goalContractBoundaryResult(ctx, runtime.activeGoal);
      return;
    }
    runtime.pendingLengthRecovery = undefined;
    endedGoalRun = undefined;
    runtime.clearAgentRun();
    // Pi-owned retries emit agent_start directly. Reaching a normal prompt
    // boundary means cleanup no longer owns the next run, so the hard-cap guard
    // must not abort it.
    if (runtime.guardAbortGoalId) runtime.guardAbortGoalId = undefined;
    const goalPrompt = runtime.consumeOwnedGoalPrompt(event.prompt);
    const ownedPromptGoalId = goalPrompt?.goalId;
    const ownedPromptBoundary = runtime.hasOwnedPromptBoundary(event.prompt);
    if (!ownedPromptGoalId) continuation.supersede();
    const activeBudgetWrapUp = runtime.hasActiveBudgetWrapUp();
    const activeGoalRecovery = runtime.hasActiveGoalRecovery();
    const allowDeliveryFallback = !activeGoalRecovery && ownedPromptGoalId === undefined && !ownedPromptBoundary;
    if (!activeBudgetWrapUp) beginQueuedInput(ctx, event.prompt, allowDeliveryFallback);
    if (!ownedPromptGoalId && !ownedPromptBoundary) {
      runtime.supersedeOwnedInputCollision(event.prompt);
      if (runtime.activeGoal?.waiting) runtime.clearGoalWait(ctx, runtime.activeGoal.id);
    }
    if (runtime.activeGoal?.status === "active" && !runtime.ownsWorkflow(runtime.activeGoal)) {
      runtime.cancelContinuationWork();
      runtime.clearGoalRecovery();
      abortCurrentTurn(ctx);
      return;
    }
    const runOrigin = activeGoalRecovery && runtime.goalRecovery?.automaticOwner ? "automatic" : "manual";
    if (activeBudgetWrapUp && runtime.activeGoal) {
      runtime.beginAgentRun(runtime.activeGoal.id, "manual");
      return goalContractBoundaryResult(ctx);
    }
    if (ownedPromptGoalId && ownedPromptGoalId !== runtime.activeGoal?.id) {
      runtime.beginAgentRun(ownedPromptGoalId, runOrigin);
      if (runtime.activeGoal?.status === "active" && !runtime.goalToolsAvailable()) {
        runtime.pauseGoalForUnavailableTools(ctx, false);
      }
      abortCurrentTurn(ctx);
      return;
    }
    if (runtime.activeGoal?.status !== "active" || !runtime.ownsWorkflow(runtime.activeGoal)) {
      return goalContractBoundaryResult(ctx);
    }
    runtime.beginAgentRun(runtime.activeGoal.id, runOrigin);
    if (!runtime.goalToolsAvailable()) {
      runtime.pauseGoalForUnavailableTools(ctx, ownedPromptGoalId !== undefined);
      return goalContractBoundaryResult(ctx);
    }
    if (goalPrompt?.resetSafetyEpoch && ownedPromptGoalId === runtime.activeGoal.id) {
      runtime.activeGoal = resetGoalSafetyEpoch(runtime.activeGoal);
      runtime.persistGoal(runtime.activeGoal);
      runtime.updateStatus(ctx, runtime.activeGoal);
    }
    return goalContractBoundaryResult(ctx, runtime.activeGoal);
  });

  pi.on("agent_start", (_event, _ctx) => {
    if (!sessionActive) return;
    runtime.pendingLengthRecovery = undefined;
    endedGoalRun = undefined;
    const activeGoal = runtime.activeGoal;
    if (activeGoal && runtime.guardAbortGoalId === activeGoal.id && activeGoal.status === "paused") {
      if (runtime.consumeQueuedNonGoalFollowUpForAgentStart()) {
        runtime.guardAbortGoalId = undefined;
        runtime.clearStaleGoalToolCallBlock();
        runtime.beginAgentRun(null, undefined);
      }
      // Unknown runs defer cleanup until their message/context boundary: custom
      // follow-ups have no input event, while bare recovery is aborted pre-provider.
      return;
    }
    runtime.beginRecoveryRunIfNeeded();
  });

  pi.on("turn_end", (event, ctx) => {
    if (!sessionActive) return;
    mixedWaitCalls = undefined;
    report.finishTurn(event);
    runtime.recordAutomaticTurn(ctx, event.message);
    if (runtime.activeGoal?.status !== "active") {
      runtime.ensureInactiveGoalContextContract(ctx);
    }
    return continuation.finishTurn(event, ctx);
  });

  pi.on("agent_end", (event, ctx) => {
    if (!sessionActive) return;
    runtime.pendingLengthRecovery = undefined;
    endedGoalRun = undefined;
    const run = runtime.finishAgentRun();
    if (run.goalId === null) return;
    if (!runtime.canRecordGoalUsage() && !runtime.hasActiveBudgetWrapUp()) return;
    if (run.goalId && run.goalId !== runtime.activeGoal?.id) return;
    if (!runtime.activeGoal) return;
    if (runtime.activeGoal.status === "budget_limited" && runtime.budgetWrapUp?.goalId === runtime.activeGoal.id) {
      runtime.recordGoalUsage(runtime.activeGoal, ctx);
      runtime.persistGoal(runtime.activeGoal);
      runtime.updateStatus(ctx, runtime.activeGoal);
      runtime.clearBudgetWrapUp();
      return;
    }
    if (runtime.activeGoal.status !== "active" || !runtime.ownsWorkflow(runtime.activeGoal)) {
      return;
    }

    const goalId = runtime.activeGoal.id;
    endedGoalRun = { goalId, aborted: false };
    const alreadyAwaitingContinuation = runtime.hasContinuationWorkForGoal(goalId);
    const finalAssistant = findFinalAssistantMessage(event.messages);

    if (!alreadyAwaitingContinuation) runtime.activeGoal = incrementGoal(runtime.activeGoal);
    runtime.recordGoalUsage(runtime.activeGoal, ctx);

    if (finalAssistant?.stopReason === "aborted") {
      runtime.clearGoalRecoveryForGoal(goalId);
      stopGoalAfterAgentEnd(ctx, runtime.activeGoal, finalAssistant, "paused");
      return;
    }

    if (finalAssistant?.stopReason === "error") {
      const nativeRecovery = isRetryableGoalInterruption(finalAssistant);
      if (!nativeRecovery && isUsageLimitedGoalInterruption(finalAssistant) && !runtime.settings.retryUsageLimits) {
        runtime.clearGoalRecoveryForGoal(goalId);
        stopGoalAfterAgentEnd(ctx, runtime.activeGoal, finalAssistant, "usage_limited");
        return;
      }
      if (
        runtime.enforceAutomaticTurnLimit(ctx, true) ||
        (run.origin === "automatic" && runtime.enforceNoProgressLimit(ctx, true))
      ) {
        return;
      }
      if (runtime.limitActiveGoalForBudget(ctx, false)) return;
      if (!runtime.goalToolsAvailable()) {
        runtime.pauseGoalForUnavailableTools(ctx);
        return;
      }
      runtime.goalRecovery = {
        goalId,
        kind: isGoalContextOverflow(finalAssistant)
          ? "compaction_retry"
          : nativeRecovery
            ? "provider_retry"
            : "provider_error",
        automaticOwner: run.origin === "automatic",
        errorMessage: finalAssistant.errorMessage,
        ...(runtime.settings.retryUsageLimits && isUsageLimitedGoalInterruption(finalAssistant)
          ? { usageLimitScope: run.usageLimitRetry ?? usageLimitScope(ctx) }
          : {}),
      };
      runtime.cancelContinuationWork();
      runtime.persistGoal(runtime.activeGoal);
      if (runtime.activeGoal?.id === goalId && runtime.ownsWorkflow(runtime.activeGoal)) {
        runtime.updateStatus(ctx, runtime.activeGoal);
      }
      return;
    }

    runtime.clearGoalRecoveryForGoal(goalId);

    if (runtime.limitActiveGoalForBudget(ctx, false)) return;
    if (!runtime.goalToolsAvailable()) {
      runtime.pauseGoalForUnavailableTools(ctx);
      return;
    }
    if (finalAssistant?.stopReason === "length") {
      runtime.pendingLengthRecovery = {
        goalId,
        kind: "compaction_retry",
        automaticOwner: run.origin === "automatic",
      };
    }
    if (
      run.origin === "automatic" &&
      runtime.recordAutomaticRunProgress(
        ctx,
        goalId,
        event.messages,
        run.toolAttempted || hasAssistantToolCall(event.messages),
      )
    ) {
      return;
    }

    const currentGoal = runtime.activeGoal;
    if (!currentGoal || currentGoal.id !== goalId || !runtime.ownsWorkflow(currentGoal)) return;
    runtime.persistGoal(currentGoal);
    const persistedGoal = runtime.activeGoal;
    if (!persistedGoal || persistedGoal.id !== goalId || !runtime.ownsWorkflow(persistedGoal)) return;
    runtime.updateStatus(ctx, persistedGoal);
    runtime.requestContinuation(persistedGoal);
  });

  pi.on("agent_settled", (event, ctx) => {
    if (!sessionActive) return;
    runtime.pendingLengthRecovery = undefined;
    const settledRun = endedGoalRun;
    endedGoalRun = undefined;
    if (runtime.activeGoal?.status === "active" && !runtime.ownsWorkflow(runtime.activeGoal)) {
      runtime.cancelContinuationWork();
      runtime.clearGoalRecovery();
      runtime.clearSettledSafetyTracking();
      return;
    }
    runtime.finalizeSettledRecovery(ctx, event.aborted === true || settledRun?.aborted === true, settledRun?.goalId);
    const resumedWait = runtime.dispatchDueGoalWait(ctx);
    if (!resumedWait) runtime.dispatchContinuationIfSettled(ctx);
    runtime.clearSettledSafetyTracking();
    report.settle(runtime, ctx, event.aborted, options.settingsPath);
  });

  function claimCompactionRecovery(goalId: string) {
    const lengthRecovery = runtime.pendingLengthRecovery?.goalId === goalId ? runtime.pendingLengthRecovery : undefined;
    if (lengthRecovery) runtime.pendingLengthRecovery = undefined;
    const recovery = lengthRecovery ?? (runtime.goalRecovery?.goalId === goalId ? runtime.goalRecovery : undefined);
    if (!recovery) return;
    runtime.goalRecovery = { ...recovery, kind: "compaction_retry" };
    runtime.cancelContinuationWork();
  }

  function goalContractBoundaryResult(ctx: StatusContext, goal?: ActiveGoal) {
    const message = runtime.goalContextContractForPrompt(ctx, goal);
    return message ? { message } : undefined;
  }

  function hasVerificationPauseGuard() {
    const goal = runtime.activeGoal;
    return goal?.status === "paused" && !goal.safetyPauseCause && runtime.guardAbortGoalId === goal.id;
  }

  function beginQueuedInput(ctx: StatusContext, prompt: string, allowDeliveryFallback: boolean) {
    const input = runtime.consumeQueuedNonGoalInput(prompt, allowDeliveryFallback);
    const verificationPaused = hasVerificationPauseGuard();
    if (input && (verificationPaused || input.behavior === "followUp")) {
      if (verificationPaused) runtime.guardAbortGoalId = undefined;
      beginNonGoalFollowUp(ctx, input.resetSafetyEpoch);
    } else if (input?.resetSafetyEpoch) {
      runtime.resetActiveSafetyEpoch(ctx);
    }
  }

  function beginNonGoalFollowUp(ctx: StatusContext, resetSafetyEpoch: boolean) {
    runtime.pendingLengthRecovery = undefined;
    runtime.clearGoalRecovery();
    runtime.clearStaleGoalToolCallBlock();
    if (resetSafetyEpoch) runtime.clearBudgetWrapUp();
    const activeGoalId = runtime.activeGoal?.status === "active" ? runtime.activeGoal.id : undefined;
    runtime.beginAgentRun(activeGoalId ?? null, activeGoalId ? "manual" : undefined);
    if (resetSafetyEpoch && activeGoalId) runtime.resetActiveSafetyEpoch(ctx);
  }

  function stopGoalAfterAgentEnd(
    ctx: StatusContext,
    goal: ActiveGoal,
    assistant: AssistantMessageLike,
    status: "paused" | "usage_limited",
  ) {
    const stoppedGoal = runtime.stopActiveGoal(ctx, {
      kind: "agent_interruption",
      expectedGoalId: goal.id,
      status,
      reason: assistant.errorMessage ?? `goal ${status} after agent interruption`,
    });
    if (!stoppedGoal) return;

    const details = assistant.errorMessage ? ` (${truncateNotification(assistant.errorMessage)})` : "";
    if (status === "paused") {
      notifyTerminal(ctx.ui, `Goal paused after interruption${details}. Run /goal resume to continue.`, "warning");
      return;
    }
    notifyTerminal(
      ctx.ui,
      `Goal stopped after provider usage limit${details}. Run /goal resume when usage is available.`,
      "warning",
    );
  }
}
