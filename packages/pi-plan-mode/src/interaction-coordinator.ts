import type { ExtensionAPI, ExtensionContext, TerminalInputHandler } from "@earendil-works/pi-coding-agent";
import { getKeybindings, isKeyRelease, isKeyRepeat, type KeyId, matchesKey } from "@earendil-works/pi-tui";
import { createPasteGuard } from "@narumitw/pi-tui-kit/input-guard";
import { configuredKeysOverlap } from "@narumitw/pi-tui-kit/key-overlap";
import {
  type ContextBoundary,
  createContextBoundary,
  type LocateContextBoundary,
  locateRawBoundary,
  parseContextBoundary,
} from "./context-boundary.js";
import {
  createInteractionContractMessage,
  interactionContractFromMessage,
  interactionDetails,
  interactionRoute,
  interactionVariant,
  latestInteractionContract,
  type PlanInteractionMode,
} from "./interaction-contract.js";
import { DEFAULT_INTERACTION_SHORTCUT, PLAN_PANE_ADJUST_KEYS, PLAN_PANE_TOGGLE_KEY } from "./interaction-shortcut.js";
import { answerPlanModeQuestions, type PlanModeQuestion, planModeQuestionCancelled } from "./question-tool.js";
import type { PlanInteractionRestoration, PlanModeState } from "./state.js";

interface InteractionDependencies {
  getState(): PlanModeState;
  setState(state: PlanModeState): void;
  persistState(): void;
  captureCurrent(ctx: ExtensionContext): () => boolean;
  clearReadyIntent(): void;
  resetFinalization(): void;
  onToggled?(mode: PlanInteractionMode, ctx: ExtensionContext): void;
  updateUi(ctx: ExtensionContext): void;
}

interface QuestionInteraction {
  toolCallId: string;
  sessionManager: ExtensionContext["sessionManager"];
  isCurrent(): boolean;
  controller: AbortController;
  discussionRequested: boolean;
  unsubscribe(): void;
}

type Contract = ReturnType<typeof createInteractionContractMessage>;

export const INTERACTION_BLOCKED =
  "Plan interaction state could not be recovered. Questionnaires are blocked; run /reload before continuing.";

export function interactionShortcutAvailable(
  bindings: Record<string, unknown>,
  shortcut: KeyId = DEFAULT_INTERACTION_SHORTCUT,
  otherShortcut?: KeyId,
) {
  const reserved = [
    ...Object.values(bindings).flatMap((value) => (Array.isArray(value) ? value : [value])),
    otherShortcut,
    "ctrl+c",
    PLAN_PANE_TOGGLE_KEY,
    ...PLAN_PANE_ADJUST_KEYS.map(([key]) => key),
  ];
  return !reserved.some(
    (key) => typeof key === "string" && configuredKeysOverlap(shortcut, key, { probeShiftedLetterSymbols: false }),
  );
}

export function createInteractionInputGuard(allowEscape = false) {
  const classify = createPasteGuard();
  return (data: string) => {
    const kind = classify(data);
    return (
      (kind === "input" || (kind === "prefix" && allowEscape && matchesKey(data, "escape"))) &&
      !isKeyRelease(data) &&
      !isKeyRepeat(data)
    );
  };
}

export function createInteractionCoordinator(pi: ExtensionAPI, dependencies: InteractionDependencies) {
  const questions = new Set<QuestionInteraction>();
  const pendingAborts = new Map<string, QuestionInteraction>();
  let shortcutInitialized = false;
  let registeredShortcut: KeyId | undefined;
  let removeSessionInput = () => {};
  let mainShortcutAllowed = true;
  let promptOpen = false;
  let failed = false;

  function mode(): PlanInteractionMode {
    return dependencies.getState().interactionMode === "discussion" ? "discussion" : "questions";
  }

  function route(ctx: ExtensionContext) {
    return failed ? undefined : interactionRoute(mode(), ctx);
  }

  function publish(ctx: ExtensionContext) {
    const expected = route(ctx);
    if (!expected) throw new Error(INTERACTION_BLOCKED);
    const { role: _role, timestamp: _timestamp, ...message } = createInteractionContractMessage(expected);
    pi.sendMessage(message, { triggerTurn: false });
  }

  function report(ctx: ExtensionContext, text: string) {
    if (ctx.hasUI) ctx.ui.notify(text, "error");
  }

  function cancelQuestions() {
    for (const question of questions) {
      question.unsubscribe();
      question.controller.abort(new DOMException("Plan question owner changed", "AbortError"));
    }
    questions.clear();
  }

  function reset() {
    cancelQuestions();
    pendingAborts.clear();
    failed = false;
    mainShortcutAllowed = true;
    promptOpen = false;
  }

  function failClosed(ctx: ExtensionContext) {
    failed = true;
    dependencies.resetFinalization();
    dependencies.clearReadyIntent();
    cancelQuestions();
    ctx.abort();
    report(ctx, INTERACTION_BLOCKED);
    return new Error(INTERACTION_BLOCKED);
  }

  function toggle(ctx: ExtensionContext): boolean {
    const isCurrent = dependencies.captureCurrent(ctx);
    if (!isCurrent() || !dependencies.getState().enabled) return false;
    if (failed) {
      report(ctx, "Questionnaires are blocked after a failed interaction transition. Run /reload before continuing.");
      return false;
    }
    const currentQuestions = [...questions].filter((question) => question.isCurrent());
    if (!ctx.isIdle() && (ctx.mode !== "tui" || currentQuestions.length === 0)) {
      if (ctx.hasUI)
        ctx.ui.notify("Wait for the agent run to settle before changing Plan interaction mode.", "warning");
      return false;
    }
    const previousState = dependencies.getState();
    const previousMode = mode();
    const nextMode = previousMode === "questions" ? "discussion" : "questions";
    try {
      dependencies.setState({ ...previousState, interactionMode: nextMode });
      dependencies.persistState();
      publish(ctx);
    } catch {
      dependencies.setState(previousState);
      try {
        dependencies.persistState();
        publish(ctx);
      } catch {
        failClosed(ctx);
        return false;
      }
      report(ctx, "Unable to change Plan interaction mode. The previous mode and questionnaire are unchanged.");
      return false;
    }
    if (!isCurrent()) return false;
    dependencies.resetFinalization();
    dependencies.clearReadyIntent();
    if (nextMode === "discussion") {
      for (const question of currentQuestions) {
        question.discussionRequested = true;
        pendingAborts.set(question.toolCallId, question);
        question.unsubscribe();
        question.controller.abort(new DOMException("Free discussion requested", "AbortError"));
      }
    }
    dependencies.onToggled?.(nextMode, ctx);
    dependencies.updateUi(ctx);
    return true;
  }

  return {
    mode,
    route,
    publish,
    toggle,
    reset,
    questionsPaused: () => failed || mode() === "discussion",
    registeredShortcut: () => registeredShortcut,
    shortcutKey: (ctx: ExtensionContext) =>
      ctx.mode === "tui" && (!promptOpen || [...questions].some((question) => question.isCurrent()))
        ? registeredShortcut
        : undefined,
    promptChanged(open: boolean, ctx: ExtensionContext) {
      if (!dependencies.captureCurrent(ctx)()) return;
      promptOpen = open;
      dependencies.updateUi(ctx);
    },
    startSession(ctx: ExtensionContext, shortcut: KeyId, otherShortcut?: KeyId) {
      removeSessionInput();
      removeSessionInput = () => {};
      if (!shortcutInitialized) {
        shortcutInitialized = true;
        if (ctx.mode === "tui") {
          try {
            if (interactionShortcutAvailable(getKeybindings().getResolvedBindings(), shortcut, otherShortcut)) {
              pi.registerShortcut(shortcut, {
                description: "Toggle Plan questionnaires and free discussion",
                handler: (shortcutCtx) => {
                  if (mainShortcutAllowed && !promptOpen) toggle(shortcutCtx);
                },
              });
              registeredShortcut = shortcut;
            }
          } catch {
            registeredShortcut = undefined;
          }
        }
      }
      const loadedShortcut = registeredShortcut;
      if (ctx.mode === "tui" && loadedShortcut) {
        const permitsInput = createInteractionInputGuard();
        removeSessionInput = ctx.ui.onTerminalInput((data) => {
          mainShortcutAllowed = permitsInput(data);
          const ownsInput =
            dependencies.getState().enabled && (!promptOpen || [...questions].some((question) => question.isCurrent()));
          if (ownsInput && matchesKey(data, loadedShortcut) && (isKeyRelease(data) || isKeyRepeat(data)))
            return { consume: true };
          return undefined;
        });
      }
    },
    disposeSession() {
      removeSessionInput();
      removeSessionInput = () => {};
      reset();
    },
    async answer(toolCallId: string, values: PlanModeQuestion[], ctx: ExtensionContext, signal?: AbortSignal) {
      if (failed || mode() === "discussion") {
        return planModeQuestionCancelled(
          values,
          "questions_paused",
          failed
            ? INTERACTION_BLOCKED
            : "Questionnaires are paused. Continue in plain text; only the user can enable questionnaires.",
        );
      }
      const isCurrent = dependencies.captureCurrent(ctx);
      const controller = new AbortController();
      const signals = [controller.signal, signal, ctx.signal].filter(
        (value): value is AbortSignal => value !== undefined,
      );
      const question: QuestionInteraction = {
        toolCallId,
        sessionManager: ctx.sessionManager,
        isCurrent,
        controller,
        discussionRequested: false,
        unsubscribe: () => {},
      };
      questions.add(question);
      try {
        const loadedShortcut = registeredShortcut;
        if (ctx.mode === "tui" && loadedShortcut) {
          const permitsInput = createInteractionInputGuard();
          const listener: TerminalInputHandler = (data) => {
            if (!permitsInput(data) || !matchesKey(data, loadedShortcut) || !isCurrent()) return undefined;
            toggle(ctx);
            return { consume: true };
          };
          question.unsubscribe = ctx.ui.onTerminalInput(listener);
        }
        return await answerPlanModeQuestions(values, ctx, {
          isCurrent,
          isEnabled: () => dependencies.getState().enabled,
          signal: AbortSignal.any(signals),
          discussionRequested: () => question.discussionRequested,
        });
      } finally {
        question.unsubscribe();
        controller.abort(new DOMException("Plan question completed", "AbortError"));
        questions.delete(question);
      }
    },
    toolExecutionEnd(toolCallId: string, ctx: ExtensionContext) {
      const question = pendingAborts.get(toolCallId);
      if (!question) return;
      pendingAborts.delete(toolCallId);
      if (question.sessionManager !== ctx.sessionManager || !question.isCurrent()) return;
      pendingAborts.clear();
      ctx.abort();
    },
    transformContext(
      messages: unknown[],
      ctx: ExtensionContext,
      locate: LocateContextBoundary = locateRawBoundary,
      fullTranscript = false,
    ): unknown[] {
      const anchored = restoreInteractionHistory(
        messages,
        dependencies.getState().interactionRestorations ?? [],
        locate,
      );
      if (!dependencies.getState().enabled) return anchored;
      const expected = route(ctx);
      if (!expected) throw failClosed(ctx);
      if (expected !== "questions") dependencies.resetFinalization();
      if (latestInteractionContract(anchored)?.route === expected) return anchored;
      const boundary = createContextBoundary(anchored, fullTranscript);
      const canonical = createInteractionContractMessage(expected, 0);
      const message = { ...canonical, details: { ...canonical.details, contextBoundary: boundary } };
      const previousState = dependencies.getState();
      try {
        dependencies.setState({
          ...previousState,
          interactionRestorations: [
            ...(previousState.interactionRestorations ?? []),
            { ...canonical.details, boundary },
          ],
        });
        dependencies.persistState();
        const { role: _role, timestamp: _timestamp, ...persisted } = message;
        pi.sendMessage(persisted, { triggerTurn: false });
      } catch {
        dependencies.setState(previousState);
        throw failClosed(ctx);
      }
      return [...anchored, message];
    },
  };
}

function insertAtBoundary(messages: unknown[], message: Contract, index: number) {
  return [...messages.slice(0, index), message, ...messages.slice(index)];
}

function restorationFromMessage(value: unknown): PlanInteractionRestoration | undefined {
  const variant = interactionContractFromMessage(value);
  if (!variant) return undefined;
  const message = value as Contract & { details: { contextBoundary?: ContextBoundary } };
  const boundary = parseContextBoundary(message.details?.contextBoundary);
  return boundary ? { ...interactionDetails(variant), boundary } : undefined;
}

function restorationKey(value: PlanInteractionRestoration): string {
  return `${interactionVariant(value)}:${value.boundary.view ?? "legacy"}:${value.boundary.length}:${value.boundary.hash}`;
}

function restoreInteractionHistory(
  messages: unknown[],
  history: readonly PlanInteractionRestoration[],
  locate: LocateContextBoundary,
): unknown[] {
  const restorations = new Map(history.map((value) => [restorationKey(value), value]));
  for (const message of messages) {
    const restored = restorationFromMessage(message);
    if (restored) restorations.set(restorationKey(restored), restored);
  }
  let result = messages;
  for (const [key, restored] of restorations) {
    const remaining = result.filter((message) => {
      const candidate = restorationFromMessage(message);
      return !candidate || restorationKey(candidate) !== key;
    });
    const index = locate(remaining, restored.boundary);
    if (index === undefined) continue;
    const variant = interactionVariant(restored);
    if (!variant) continue;
    const canonical = createInteractionContractMessage(variant, 0);
    const message = { ...canonical, details: { ...canonical.details, contextBoundary: restored.boundary } };
    result = insertAtBoundary(remaining, message, index);
  }
  return result;
}
