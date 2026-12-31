import { randomUUID } from "node:crypto";
import { watch } from "node:fs";
import { basename, dirname } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type {
  ContextEvent,
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  InputEvent,
  InputSource,
} from "@earendil-works/pi-coding-agent";
import { completePlanArguments } from "./command.js";
import {
  normalizePlanModeCompletion,
  PLAN_MODE_COMPLETE_PARAMS,
  PLAN_MODE_COMPLETE_TOOL_NAME,
  planModeCompleted,
  renderPlanModeCompletion,
  validatePlanText,
} from "./completion-tool.js";
import { CONTEXT_BOUNDARY_TYPE, createTranscriptBoundaryLocator, planContextEvent } from "./context-boundary.js";
import {
  CONTEXT_RESTORATION_TYPE,
  contextRestorations,
  restoreImplementationContext,
  restoreModeContext,
} from "./context-restoration.js";
import {
  DRAFT_CONTRACT_TYPE,
  type DraftAuthorization,
  hasHistoricalDraftGrant,
  hasStandaloneAssistantToolCall,
  reconcileDraftContract,
} from "./draft-contract.js";
import { isStaleExtensionContextError } from "./extension-runtime.js";
import {
  createFinalizationRequestCoordinator,
  DISCUSSION_FINALIZE_PLAN_PROMPT,
  draftFinalizationPrompt,
  FINALIZE_PLAN_PROMPT,
  type FinalizationRunOutcome,
  RETRY_FINALIZE_PLAN_PROMPT,
} from "./finalization-request.js";
import { createDeferredFreshHandoffCoordinator } from "./fresh-handoff-coordinator.js";
import {
  formatHistoryImplementationPrompt,
  formatImplementationHandoff,
  formatTransferredPlanPrompt,
  startFreshImplementationFromState,
} from "./fresh-implementation.js";
import {
  createImplementationRetentionCoordinator,
  implementationRetentionPreview,
} from "./implementation-retention.js";
import { INTERACTION_CONTRACT_MESSAGE_TYPE, type PlanInteractionMode } from "./interaction-contract.js";
import { createInteractionCoordinator, INTERACTION_BLOCKED } from "./interaction-coordinator.js";
import {
  invalidPlanMessage,
  latestAssistantStopReason,
  latestAssistantText,
  messageTextContent,
  parseProposedPlan,
} from "./message-transform.js";
import {
  createModeContractMessage,
  hasModeContractArtifact,
  latestModeContract,
  MODE_CONTRACT_MESSAGE_TYPE,
  modeContractPublicationId,
  type PlanModeContract,
} from "./mode-contract.js";
import { createPlanActionController, type FreshImplementationTiming } from "./plan-action-controller.js";
import { createPlanDraftController, DRAFT_TOOL_NAMES, isActiveNativeDraftTool } from "./plan-draft.js";
import { createPlanExportController } from "./plan-export-controller.js";
import { createPlanPaneController } from "./plan-pane.js";
import { createPlanPaneShortcut } from "./plan-pane-shortcut.js";
import {
  clearPlanModeUi,
  planModeStatusText as formatPlanModeStatusText,
  showStoredPlan,
  updatePlanModeUi,
} from "./presentation.js";
import { renderPlanModeQuestionCall, renderPlanModeQuestionResult } from "./question-renderer.js";
import {
  normalizePlanModeQuestionParams,
  PLAN_MODE_QUESTION_PARAMS,
  PLAN_MODE_QUESTION_TOOL_NAME,
  planModeQuestionCancelled,
} from "./question-tool.js";
import { assertPlanModeHelperToolsAvailable, planModeHelperToolsAvailable } from "./required-tools.js";
import { preflightSavedPlanImplementation, savedPlanBlocksNewWorkflow } from "./saved-plan-preflight.js";
import {
  awaitPlanModeSettingsWrites,
  configuredImplementationPlanRetention,
  configuredInteractionShortcut,
  configuredPlanModeToggleShortcut,
  configuredPlanPane,
  configuredPlanPaneWidthRatio,
  configuredRememberInteractionMode,
  configuredThinkingLevel,
  type ImplementationPlanRetention,
  type PlanModeSettings,
  type PlanModeSettingsPatch,
  planModeSettingsPath,
  readPlanModeSettings,
  type UpdatePlanModeSettingsOptions,
  updatePlanModeSettings,
} from "./settings.js";
import {
  type ImplementationRuntimeSelection,
  type PlanCompletionSource,
  type PlanModeState,
  type PlanModeWorkflowToolPolicy,
  restorePlanModeState,
} from "./state.js";
import { createPlanModeStatePersistence } from "./state-persistence.js";
import { planModeToolAvailability } from "./tool-availability.js";
import {
  canSelectToolInPlanMode,
  classifyPlanModeTool,
  findBlockedCommandSegment,
  findBlockedPowerShellCommandSegment,
  hasNativeToolSource,
  normalizeRgPathBraceExpansion,
  readCommand,
} from "./tool-policy.js";
import {
  compareTools,
  filterAvailableSelectedToolNames,
  planModeToolSelection,
  snapshotPlanModeSelectedNames,
} from "./tool-selection.js";
import { WorkflowMutex, type WorkflowMutexOwner } from "./workflow-mutex.js";

const STATE_ENTRY_TYPE = "plan-mode-state";
const PROPOSED_PLAN_MESSAGE_TYPE = "proposed-plan";
const RECOVERED_RUNTIME_ADMISSION_INPUT_MESSAGE_TYPE = "plan-mode-recovered-input";
const PLAN_ENABLED_NOTIFICATION =
  "Plan mode enabled. Project files remain read-only; a managed draft may be available.";

const STARTUP_BLOCKED_MESSAGE =
  "Plan mode could not start. The prompt was not sent. Retry with /plan start or use /plan exit to continue in Normal mode.";

function startsInPlanMode(ctx: ExtensionContext): boolean {
  const value = process.env.PI_PLAN_MODE?.trim().toLowerCase();
  if (value !== "1" && value !== "true" && value !== "yes" && value !== "on") return false;
  return ctx.sessionManager
    .getEntries()
    .every(
      (entry) =>
        entry.type === "model_change" ||
        entry.type === "thinking_level_change" ||
        entry.type === "session_info" ||
        (entry.type === "custom" && entry.customType !== STATE_ENTRY_TYPE) ||
        (entry.type === "custom_message" && !entry.display && entry.customType !== MODE_CONTRACT_MESSAGE_TYPE),
    );
}

const BLOCKED_MUTATING_TOOLS = new Set(["edit", "write", "update_plan"]);
const DEFAULT_TOOLS = ["read", "bash", "edit", "write"];
interface ReadyPresentationIntent {
  nonce: number;
  plan: string;
  source: PlanCompletionSource;
  showMenu: boolean;
}
interface DeferredFreshImplementation {
  ctx: ExtensionContext;
  sourceSession: object;
  menuGeneration: number;
  workflowGeneration: number;
  workflowOwner: WorkflowMutexOwner | undefined;
  enabled: boolean;
  plan: string;
  source: PlanCompletionSource;
  savedPlan: PlanModeState["savedPlan"];
  retention: ImplementationPlanRetention;
  runtime: ImplementationRuntimeSelection | undefined;
  menuIsCurrent(): boolean;
}
interface PendingWorkflowToolPolicy {
  generation: number;
  mode: "resolve" | "revalidate";
}
type ImplementationRuntimeApplicationResult = "ready" | "blocked" | "stale";
interface ActiveImplementationRuntimeApplication {
  sessionManager: ExtensionContext["sessionManager"];
  completion: Promise<ImplementationRuntimeApplicationResult>;
  drainOnShutdown: boolean;
  holdForAdmission: boolean;
}
interface QueuedRuntimeAdmissionInput {
  sessionManager: ExtensionContext["sessionManager"];
  text: string;
  images?: NonNullable<InputEvent["images"]>;
  source: InputSource;
}
type InteractiveUi = typeof import("./interactive-ui.js");

interface PlanModeDependencies {
  readSettings?(): ReturnType<typeof readPlanModeSettings>;
  updateSettings?(
    patch: PlanModeSettingsPatch,
    options?: UpdatePlanModeSettingsOptions,
  ): ReturnType<typeof updatePlanModeSettings>;
  settingsPath?: string;
  loadInteractiveUi?(): Promise<InteractiveUi>;
}

export default function planMode(pi: ExtensionAPI, dependencies: PlanModeDependencies = {}) {
  const workflowMutex = new WorkflowMutex(pi);
  let workflowOwner: WorkflowMutexOwner | undefined;
  let currentSession: object | undefined;
  let currentSessionContext: ExtensionContext | undefined;
  let shutdownStarted = false;
  let shutdownTask: Promise<void> | undefined;
  let widgetStates = createWidgetStates();
  const planPane = createPlanPaneController();
  const ownsPlanPane = (ctx: ExtensionContext) =>
    !shutdownStarted && currentSession === ctx.sessionManager && state.enabled && workflowMutex.isOwner(workflowOwner);
  const paneShortcut = createPlanPaneShortcut(
    pi,
    (ctx) => {
      if (ownsPlanPane(ctx)) planPane.toggle(ctx.sessionManager);
    },
    (ctx, data, canToggle) => ownsPlanPane(ctx) && planPane.handleInput(ctx.sessionManager, data, canToggle),
  );
  let liveCompletion: { session: ExtensionContext["sessionManager"]; toolCallId: string; plan: string } | undefined;
  const draft = createPlanDraftController();
  let interactiveUiPromise: Promise<InteractiveUi> | undefined;
  const loadInteractiveUi = () => {
    if (dependencies.loadInteractiveUi) return dependencies.loadInteractiveUi();
    if (!interactiveUiPromise) {
      interactiveUiPromise = import("./interactive-ui.js").catch((error) => {
        interactiveUiPromise = undefined;
        throw error;
      });
    }
    return interactiveUiPromise;
  };
  const explicitPlanModeSettingsPath = dependencies.settingsPath;
  let state: PlanModeState = { enabled: false, awaitingAction: false };
  let settings: PlanModeSettings = { thinkingLevel: "inherit" };
  let interactionModeSaves: { pending?: { mode: PlanInteractionMode } } = {};
  let paneWidthSaves: { pending?: { ratio: number } } = {};
  let startupToggleShortcut: ReturnType<typeof configuredPlanModeToggleShortcut>;
  let shortcutInitialized = false;
  let workflowAllowedToolNames: string[] | undefined;
  let pendingWorkflowToolPolicy: PendingWorkflowToolPolicy | undefined;
  let publishedContract: { mode: PlanModeContract; id?: string } | undefined;
  let modeContractsRelevant = false;
  let readyPresentationIntent: ReadyPresentationIntent | undefined;
  let readyMenuController = new AbortController();
  let latestCommandContext: ExtensionCommandContext | undefined;
  let stagedFreshImplementation: DeferredFreshImplementation | undefined;
  const deferredFreshHandoff = createDeferredFreshHandoffCoordinator();
  let nextReadyPresentationNonce = 0;
  let menuGeneration = 0;
  let workflowGeneration = 0;
  let newSessionSetup: "refresh" | "announce-plan" | undefined;
  let activeImplementationRuntimeApplication: ActiveImplementationRuntimeApplication | undefined;
  let pendingRuntimeAdmissionSession: object | undefined;
  let queuedRuntimeAdmissionInputs: QueuedRuntimeAdmissionInput[] = [];
  let menuController = new AbortController();
  let settingsWatch: ReturnType<typeof watch> | undefined;
  let settingsReloadTimer: ReturnType<typeof setTimeout> | undefined;
  let settingsReadRevision = 0;
  const implementationRetention = createImplementationRetentionCoordinator();
  const finalizationRequest = createFinalizationRequestCoordinator();
  const statePersistence = createPlanModeStatePersistence(STATE_ENTRY_TYPE, (snapshot) =>
    pi.appendEntry<PlanModeState>(STATE_ENTRY_TYPE, snapshot),
  );
  const persistState = () => statePersistence.persist(state, currentSessionContext?.sessionManager.getBranch() ?? []);
  const interaction = createInteractionCoordinator(pi, {
    getState: () => state,
    setState: (next) => {
      state = next;
    },
    persistState,
    captureCurrent: (ctx) => {
      const session = ctx.sessionManager;
      const generation = workflowGeneration;
      const sessionGeneration = menuGeneration;
      const owner = workflowOwner;
      return () =>
        currentSession === session &&
        generation === workflowGeneration &&
        sessionGeneration === menuGeneration &&
        !menuController.signal.aborted &&
        workflowMutex.isOwner(owner);
    },
    clearReadyIntent: () => {
      invalidateReadyMenu();
      readyPresentationIntent =
        readyPresentationIntent?.source === "legacy_proposed_plan"
          ? { ...readyPresentationIntent, showMenu: false }
          : undefined;
    },
    resetFinalization: () => finalizationRequest.reset(),
    onToggled: (mode, ctx) => void saveLastInteractionMode(mode, ctx),
    updateUi,
  });
  const planExports = createPlanExportController({
    getState: () => state,
    getSettings: () => settings,
    finishReady: (ctx) => {
      exitPlanMode(ctx);
    },
  });
  const planActions = createPlanActionController({
    loadInteractiveUi,
    getState: () => state,
    captureLifecycle: captureMenuLifecycle,
    statusText: planStatusText,
    getThinkingLevel: () => pi.getThinkingLevel(),
    getSettings: () => settings,
    implementationOutcome,
    getExportDestination: (ctx) => planExports.getDestination(ctx),
    show: (ctx) => showStoredPlan(pi, ctx, state),
    finalize: requestFinalPlan,
    implementHere: startImplementation,
    implementFresh: startFreshImplementation,
    exportPlan: exportPlan,
    settings: showSettings,
    save: savePlanForLater,
    stay: updateUi,
    toggleInteraction: (ctx) => {
      interaction.toggle(ctx);
    },
    exitReady: (ctx) => {
      if (exitPlanMode(ctx)) {
        ctx.ui.notify("Plan mode disabled. Proposed plan discarded.", "info");
      }
    },
    clearSaved: (ctx) => {
      if (exitPlanMode(ctx)) ctx.ui.notify("Saved plan cleared.", "info");
    },
  });

  pi.registerTool({
    name: PLAN_MODE_QUESTION_TOOL_NAME,
    label: "Plan question",
    description:
      "Ask structured questions only when the latest effective Plan contract explicitly says /plan mode is active. Results use up to 50 KiB; full answers remain in tool result details. Tool visibility alone does not activate Plan mode. Never call for ordinary planning requests, the writing-plans skill, roadmaps, checklists, or plan-file work.",
    parameters: PLAN_MODE_QUESTION_PARAMS,
    renderCall: renderPlanModeQuestionCall,
    renderResult: renderPlanModeQuestionResult,
    async execute(toolCallId, params: unknown, signal, _onUpdate, ctx) {
      if (!state.enabled || !workflowMutex.isOwner(workflowOwner)) {
        return planModeQuestionCancelled(
          [],
          "plan_mode_inactive",
          "Error: plan_mode_question is only available while Plan mode is active.",
        );
      }

      const parsed = normalizePlanModeQuestionParams(params);
      if (!parsed.ok) {
        return planModeQuestionCancelled([], "invalid_input", `Error: ${parsed.error}`);
      }
      if (currentSession !== ctx.sessionManager || shutdownStarted) {
        return planModeQuestionCancelled(parsed.questions, "stale", "Plan-mode question expired.");
      }
      finalizationRequest.satisfy();
      if (signal?.aborted || ctx.signal?.aborted) {
        return planModeQuestionCancelled(parsed.questions, "stale", "Plan-mode question interrupted.");
      }

      if (interaction.questionsPaused()) return interaction.answer(toolCallId, parsed.questions, ctx, signal);
      if (interaction.route(ctx) !== "questions") {
        return planModeQuestionCancelled(
          parsed.questions,
          "ui_unavailable",
          "Unable to ask Plan-mode questions because interactive UI is not available.",
        );
      }

      const resumePane = ownsPlanPane(ctx) ? planPane.pauseForQuestion() : undefined;
      try {
        return await interaction.answer(toolCallId, parsed.questions, ctx, signal);
      } finally {
        resumePane?.();
      }
    },
  });

  pi.registerTool({
    name: PLAN_MODE_COMPLETE_TOOL_NAME,
    label: "Complete plan",
    description:
      "Submit a decision-ready plan only when the latest effective Plan contract explicitly says /plan mode is active, and call it alone as the final action. Tool visibility alone does not activate Plan mode. Never call for ordinary planning requests, the writing-plans skill, roadmaps, checklists, or plan-file work.",
    parameters: PLAN_MODE_COMPLETE_PARAMS,
    renderResult(result, options, _theme, context) {
      return renderPlanModeCompletion(result, options, context, (toolCallId, plan) => {
        const completion = liveCompletion;
        return (
          completion !== undefined &&
          completion.session === currentSession &&
          completion.toolCallId === toolCallId &&
          completion.plan === plan &&
          state.enabled &&
          state.awaitingAction &&
          state.latestPlan === plan &&
          state.latestPlanSource === PLAN_MODE_COMPLETE_TOOL_NAME &&
          planPane.showsCompletedPlan(completion.session, plan)
        );
      });
    },
    async execute(toolCallId, params: unknown, signal, _onUpdate, ctx) {
      if (
        !state.enabled ||
        currentSession !== ctx.sessionManager ||
        shutdownStarted ||
        !workflowMutex.isOwner(workflowOwner)
      ) {
        throw new Error("plan_mode_complete is only available while Plan mode is active");
      }
      let plan: string;
      if (managedDraft(ctx)) {
        const isCurrent = captureDraftOwner(ctx);
        const runSignal = signal ?? ctx.signal;
        plan = await draft.snapshot(ctx.cwd, isCurrent, runSignal).catch(async (error: unknown) => {
          if (isCurrent() && !runSignal?.aborted && !draft.hasPendingMutations())
            await refreshDraftPreview(ctx, runSignal);
          throw error;
        });
        if (!isCurrent()) throw new Error("Plan workflow changed while completing the draft.");
      } else {
        const parsed = normalizePlanModeCompletion(params);
        if (!parsed.ok) throw new Error(parsed.error);
        plan = parsed.plan;
      }
      acceptCompletedPlan(plan, PLAN_MODE_COMPLETE_TOOL_NAME, ctx);
      if (ctx.mode === "tui" && ctx.hasUI) liveCompletion = { session: ctx.sessionManager, toolCallId, plan };
      return planModeCompleted(plan);
    },
  });

  pi.registerCommand("plan", {
    description: "Enter or manage Codex-like Plan mode",
    getArgumentCompletions: completePlanArguments,
    handler: async (args, ctx) => {
      latestCommandContext = ctx;
      const prompt = args.trim();
      const command = prompt.toLowerCase();
      if (command === "start") {
        if (savedPlanBlocksNewWorkflow(ctx, state.savedPlan !== undefined && !state.enabled)) return;
        if (state.enabled) {
          ctx.ui.notify("Plan mode is already active.", "info");
          return;
        }
        if (enterPlanMode(ctx)) {
          ctx.ui.notify(PLAN_ENABLED_NOTIFICATION, "info");
        }
        return;
      }
      if (command === "show") {
        showStoredPlan(pi, ctx, state);
        return;
      }
      if (command === "finalize") {
        requestFinalPlan(ctx);
        return;
      }
      if (command === "implement") {
        if (!(state.enabled && state.latestPlan?.trim()) && !state.savedPlan?.plan.trim()) {
          ctx.ui.notify("No completed plan is available to implement.", "warning");
          return;
        }
        await startImplementation(ctx);
        return;
      }
      if (command === "save") {
        savePlanForLater(ctx);
        return;
      }
      if (command === "settings") {
        if (!ctx.hasUI) {
          throw new Error("/plan settings requires TUI or RPC mode and is unavailable here.");
        }
        const lifecycle = captureMenuLifecycle();
        await showSettings(ctx, lifecycle.signal, lifecycle.isCurrent);
        return;
      }
      const exportMatch = /^export(?:\s+([\s\S]+))?$/iu.exec(prompt);
      if (exportMatch) {
        const lifecycle = captureMenuLifecycle();
        await exportPlan(ctx, exportMatch[1], lifecycle.signal, lifecycle.isCurrent);
        return;
      }
      if (command === "exit" || command === "off") {
        const notification = planModeDisableNotification();
        if (exitPlanMode(ctx)) ctx.ui.notify(notification, "info");
        return;
      }
      if (command === "tools") {
        if (savedPlanBlocksNewWorkflow(ctx, state.savedPlan !== undefined && !state.enabled)) return;
        if (state.enabled) {
          const message =
            "Plan-mode tools are locked while Planning is active. Exit Plan mode and choose tools before starting again.";
          if (!ctx.hasUI) throw new Error(message);
          ctx.ui.notify(message, "warning");
          return;
        }
        if (!ctx.hasUI) {
          throw new Error("/plan tools requires TUI or RPC mode and is unavailable here.");
        }
        await showLaunchMenu(ctx, "tools");
        return;
      }
      if (prompt) {
        if (savedPlanBlocksNewWorkflow(ctx, state.savedPlan !== undefined && !state.enabled)) return;
        enterPlanModeWithPrompt(prompt, ctx);
        return;
      }
      if (!ctx.hasUI) {
        throw new Error(
          "The interactive /plan menu is unavailable in print and JSON modes. Use /plan start or /plan <prompt>.",
        );
      }
      const widgetState = currentWidgetState();
      if (ctx.mode === "tui" && widgetState.collapsed) {
        widgetState.collapsed = false;
        updateUi(ctx);
      }
      if (!state.enabled) {
        if (state.activeImplementation && ctx.hasUI) {
          await showActivePlanMenu(ctx);
          return;
        }
        if (state.savedPlan) {
          await planActions.showSaved(ctx);
          return;
        }
        await showLaunchMenu(ctx);
        return;
      }
      await planActions.showCurrent(ctx);
    },
  });

  const initializePlanModeShortcut = () => {
    if (shortcutInitialized) return;
    const shortcut = configuredPlanModeToggleShortcut(settings);
    if (shortcut) {
      pi.registerShortcut(shortcut, {
        description: "Toggle Plan mode",
        handler: (ctx) => {
          if (paneShortcut.allowsModeToggle(ctx)) togglePlanMode(ctx);
        },
      });
    }
    startupToggleShortcut = shortcut;
    shortcutInitialized = true;
  };

  const readPlanModeRuntimeSettings = async () => {
    return dependencies.readSettings?.() ?? readPlanModeSettings(explicitPlanModeSettingsPath);
  };

  const applyPlanModeSettings = async (
    generation: number,
    ctx: ExtensionContext | undefined,
    showWarnings: boolean,
  ) => {
    const revision = ++settingsReadRevision;
    const loadedSettings = await readPlanModeRuntimeSettings();
    if (revision !== settingsReadRevision || generation !== menuGeneration || menuController.signal.aborted) {
      return undefined;
    }
    if (!showWarnings && loadedSettings.kind === "invalid") return loadedSettings;
    settings = loadedSettings.kind === "loaded" ? loadedSettings.settings : { thinkingLevel: "inherit" };
    if (!ctx) return loadedSettings;
    if (!showWarnings) {
      updatePlanPane(ctx);
      return loadedSettings;
    }
    if (loadedSettings.kind === "invalid") {
      ctx.ui.notify(`pi-plan-mode settings ignored: ${loadedSettings.reason}`, "warning");
    }
    if (loadedSettings.notice) {
      ctx.ui.notify(loadedSettings.notice, "warning");
    }
    return loadedSettings;
  };

  const stopPlanModeSettingsWatch = () => {
    if (settingsReloadTimer) {
      clearTimeout(settingsReloadTimer);
      settingsReloadTimer = undefined;
    }
    settingsWatch?.close();
    settingsWatch = undefined;
  };

  const schedulePlanModeSettingsReload = (generation: number) => {
    if (generation !== menuGeneration || menuController.signal.aborted) return;
    settingsReadRevision += 1;
    if (settingsReloadTimer) {
      clearTimeout(settingsReloadTimer);
      settingsReloadTimer = undefined;
    }
    settingsReloadTimer = setTimeout(() => {
      settingsReloadTimer = undefined;
      void applyPlanModeSettings(generation, currentSessionContext, false);
    }, 75);
    settingsReloadTimer.unref?.();
  };

  const startPlanModeSettingsWatch = (generation: number) => {
    stopPlanModeSettingsWatch();
    if (dependencies.readSettings) return;
    const pathToWatch = explicitPlanModeSettingsPath ?? planModeSettingsPath();
    try {
      const directory = dirname(pathToWatch);
      const fileName = basename(pathToWatch);
      const watcher = watch(directory, { persistent: false }, (event, changedFile) => {
        if (event !== "rename" && event !== "change") return;
        if (!changedFile || changedFile.toString() !== fileName) return;
        schedulePlanModeSettingsReload(generation);
      });
      watcher.on("error", () => {
        stopPlanModeSettingsWatch();
      });
      settingsWatch = watcher;
    } catch {
      stopPlanModeSettingsWatch();
    }
  };

  pi.on("session_start", async (event, ctx) => {
    draft.reset();
    liveCompletion = undefined;
    paneShortcut.disposeSession();
    planPane.reset();
    stopPlanModeSettingsWatch();
    interaction.disposeSession();
    invalidateReadyMenu();
    cancelDeferredFreshImplementation();
    const generation = ++menuGeneration;
    finalizationRequest.reset();
    widgetStates = createWidgetStates();
    currentSession = ctx.sessionManager;
    currentSessionContext = ctx;
    shutdownStarted = false;
    shutdownTask = undefined;
    workflowOwner = undefined;
    workflowMutex.bindSession(ctx.sessionManager);
    newSessionSetup = event.reason === "new" ? "refresh" : undefined;
    pendingRuntimeAdmissionSession = undefined;
    queuedRuntimeAdmissionInputs = [];
    menuController.abort(new DOMException("Plan-mode session replaced", "AbortError"));
    menuController = new AbortController();
    readyPresentationIntent = undefined;
    latestCommandContext = undefined;
    workflowAllowedToolNames = undefined;
    pendingWorkflowToolPolicy = undefined;
    implementationRetention.reset();
    settings = { thinkingLevel: "inherit" };
    interactionModeSaves = {};
    paneWidthSaves = {};
    const branch = ctx.sessionManager.getBranch();
    const restoredState = restorePlanModeState(branch, STATE_ENTRY_TYPE);
    statePersistence.restore(restoredState);
    restoreModeContractTracking(branch, restoredState);
    state = { enabled: false, awaitingAction: false };
    await applyPlanModeSettings(generation, ctx, true);
    if (generation !== menuGeneration || menuController.signal.aborted) return;
    initializePlanModeShortcut();
    interaction.startSession(ctx, configuredInteractionShortcut(settings), startupToggleShortcut);
    planPane.setPlanModeShortcut(startupToggleShortcut);
    paneShortcut.startSession(ctx, startupToggleShortcut);
    startPlanModeSettingsWatch(generation);
    if (!installRestoredState(restoredState, ctx)) return;
    if ((event.reason === "startup" || event.reason === "new") && !state.enabled && startsInPlanMode(ctx)) {
      state = { ...state, startupPending: true };
      try {
        if (enterPlanMode(ctx)) {
          if (event.reason === "new") newSessionSetup = "announce-plan";
          else ctx.ui.notify(PLAN_ENABLED_NOTIFICATION, "info");
        }
      } finally {
        if (!state.enabled) persistState();
      }
    }
    implementationRetention.restore(state.activeImplementation);
    updateUi(ctx);
    const isCurrent = captureMenuLifecycle().isCurrent;
    await refreshDraftPreview(ctx);
    if (!isCurrent()) return;
    if (event.reason !== "new") await applyPendingImplementationRuntime(ctx);
  });

  pi.on("session_before_tree", (event, ctx) => {
    if (runtimeAdmissionIsPending(ctx.sessionManager)) {
      if (ctx.hasUI) {
        ctx.ui.notify(
          "Wait for fresh implementation startup to admit the pending prompts before changing branches.",
          "warning",
        );
      }
      return { cancel: true };
    }
    const target = ctx.sessionManager.getEntry(event.preparation.targetId);
    if (
      target?.type !== "custom_message" ||
      (target.customType !== MODE_CONTRACT_MESSAGE_TYPE && target.customType !== INTERACTION_CONTRACT_MESSAGE_TYPE)
    ) {
      return;
    }
    if (ctx.hasUI) {
      ctx.ui.notify(
        "Plan mode transition markers are internal. Select the adjacent conversation entry instead.",
        "warning",
      );
    }
    return { cancel: true };
  });

  pi.on("session_tree", async (_event, ctx) => {
    cancelDeferredFreshImplementation();
    advanceWorkflowGeneration();
    menuGeneration += 1;
    menuController.abort(new DOMException("Plan-mode tree branch changed", "AbortError"));
    menuController = new AbortController();
    readyPresentationIntent = undefined;
    latestCommandContext = undefined;
    pendingRuntimeAdmissionSession = undefined;
    queuedRuntimeAdmissionInputs = [];
    implementationRetention.reset();
    const branch = ctx.sessionManager.getBranch();
    const restoredState = restorePlanModeState(branch, STATE_ENTRY_TYPE);
    restoreModeContractTracking(branch, restoredState);
    statePersistence.restore(restoredState);
    if (!installRestoredState(restoredState, ctx)) return;
    implementationRetention.restore(state.activeImplementation);
    startPlanModeSettingsWatch(menuGeneration);
    updateUi(ctx);
    const isCurrent = captureMenuLifecycle().isCurrent;
    await refreshDraftPreview(ctx);
    if (isCurrent()) await applyPendingImplementationRuntime(ctx);
  });

  pi.on("thinking_level_select", (event) => {
    if (shutdownStarted || !state.enabled || !state.appliedThinkingLevel) return;
    if (event.level !== state.appliedThinkingLevel) {
      state = {
        ...state,
        manualThinkingLevel: event.level,
        previousThinkingLevel: undefined,
        appliedThinkingLevel: undefined,
      };
      persistState();
    }
  });

  pi.on("session_shutdown", (_event, ctx) => {
    if (currentSession !== undefined && currentSession !== ctx.sessionManager) {
      workflowMutex.unbindSession(ctx.sessionManager);
      return;
    }
    shutdownTask ??= shutdownPlanModeSession(ctx);
    return shutdownTask;
  });

  async function shutdownPlanModeSession(ctx: ExtensionContext) {
    shutdownStarted = true;
    draft.reset();
    liveCompletion = undefined;
    paneShortcut.disposeSession();
    planPane.reset();
    stopPlanModeSettingsWatch();
    interaction.disposeSession();
    invalidateReadyMenu();
    cancelDeferredFreshImplementation();
    const shutdownSession = ctx.sessionManager;
    const runtimeApplication =
      activeImplementationRuntimeApplication?.sessionManager === shutdownSession &&
      activeImplementationRuntimeApplication.drainOnShutdown
        ? activeImplementationRuntimeApplication
        : undefined;
    const queuedInputs = takeQueuedRuntimeAdmissionInputs(shutdownSession);
    for (const queued of queuedInputs) {
      pi.sendMessage(
        {
          customType: RECOVERED_RUNTIME_ADMISSION_INPUT_MESSAGE_TYPE,
          content: runtimeAdmissionInputContent(queued),
          display: true,
          details: { source: queued.source },
        },
        { triggerTurn: false },
      );
    }
    finalizationRequest.reset();
    const shutdownGeneration = ++menuGeneration;
    menuController.abort(new DOMException("Plan-mode session shut down", "AbortError"));
    readyPresentationIntent = undefined;
    latestCommandContext = undefined;
    newSessionSetup = undefined;
    pendingRuntimeAdmissionSession = undefined;
    queuedRuntimeAdmissionInputs = [];
    workflowAllowedToolNames = undefined;
    pendingWorkflowToolPolicy = undefined;
    implementationRetention.reset();
    const shutdownIsCurrent = () =>
      shutdownGeneration === menuGeneration && (currentSession === undefined || currentSession === shutdownSession);
    if (runtimeApplication) await runtimeApplication.completion;
    if (!shutdownIsCurrent()) {
      if (currentSession !== shutdownSession) workflowMutex.unbindSession(shutdownSession);
      return;
    }
    await awaitPlanModeSettingsWrites(dependencies.settingsPath);
    if (!shutdownIsCurrent()) {
      if (currentSession !== shutdownSession) workflowMutex.unbindSession(shutdownSession);
      return;
    }
    try {
      captureManualThinkingLevel();
      persistState();
    } finally {
      try {
        if (state.enabled) restoreThinkingLevel();
      } finally {
        clearUi(ctx);
        releaseWorkflowOwner();
        workflowMutex.unbindSession(ctx.sessionManager);
        if (currentSession === ctx.sessionManager) {
          currentSession = undefined;
          currentSessionContext = undefined;
          widgetStates = createWidgetStates();
        }
      }
    }
  }

  pi.on("tool_call", async (event, ctx) => {
    if (state.startupPending) return { block: true, reason: STARTUP_BLOCKED_MESSAGE };
    const requiredHelper =
      event.toolName === PLAN_MODE_QUESTION_TOOL_NAME || event.toolName === PLAN_MODE_COMPLETE_TOOL_NAME;
    if (!state.enabled) {
      if (!requiredHelper) return;
      return {
        block: true,
        reason: `${event.toolName} is only available while Plan mode is active.`,
      };
    }
    if (!workflowMutex.isOwner(workflowOwner)) {
      return {
        block: true,
        reason: `Plan mode blocks tool '${event.toolName}' because workflow ownership is unavailable.`,
      };
    }
    if (managedDraft(ctx)) {
      if (event.toolName === "write" || event.toolName === "edit") {
        if (
          !captureDraftOwner(ctx)() ||
          state.awaitingAction ||
          event.parentToolCallId ||
          !isActiveNativeDraftTool(toolByName(event.toolName), new Set(safeGetActiveTools()))
        ) {
          return { block: true, reason: "Only direct, active Pi native tools may change an unfinished Plan draft." };
        }
        try {
          draft.admit(event.toolCallId, event.input.path);
          return;
        } catch (error) {
          return { block: true, reason: error instanceof Error ? error.message : "The draft path cannot be verified." };
        }
      }
      if (
        event.toolName === PLAN_MODE_COMPLETE_TOOL_NAME &&
        (event.parentToolCallId ||
          !hasStandaloneAssistantToolCall(ctx.sessionManager.getBranch(), event.toolCallId, event.toolName))
      ) {
        return { block: true, reason: "Call plan_mode_complete alone, directly, after the draft is ready." };
      }
    }
    if (BLOCKED_MUTATING_TOOLS.has(event.toolName)) {
      return {
        block: true,
        reason:
          event.toolName === "update_plan"
            ? "Plan mode blocks update_plan because it tracks execution progress rather than conversational planning."
            : `Plan mode blocks mutating tool '${event.toolName}'.`,
      };
    }
    if (requiredHelper) return;

    const calledTool = toolByName(event.toolName);
    const activeToolNames = new Set(safeGetActiveTools());
    if (!calledTool) {
      return {
        block: true,
        reason: activeToolNames.has(event.toolName)
          ? `Plan mode blocks tool '${event.toolName}' because its safe policy metadata is unavailable.`
          : `Plan mode blocks tool '${event.toolName}' because it is not registered or active. Register and activate it before starting the next Plan workflow.`,
      };
    }
    if (!calledTool.sourceInfo?.source) {
      return {
        block: true,
        reason: `Plan mode blocks tool '${event.toolName}' because its safe policy metadata is unavailable.`,
      };
    }
    if (classifyPlanModeTool(calledTool) === "blocked") {
      return {
        block: true,
        reason: `Plan mode blocks tool '${event.toolName}' because its built-in policy is blocked and settings cannot enable it.`,
      };
    }
    const allowedToolNames = new Set(planModePolicyToolNames());
    const availability = planModeToolAvailability(
      calledTool,
      activeToolNames,
      event.parentToolCallId ? "nested" : "model",
    );
    if (availability !== "available") {
      const reason =
        availability === "inactive"
          ? allowedToolNames.has(event.toolName)
            ? "it was admitted to the active Plan workflow but is currently inactive. Reactivate it to continue without restarting."
            : "it is registered but inactive. Activate it before starting the next Plan workflow."
          : availability === "hidden"
            ? "it is hidden in Pi. Stored selection cannot enable hidden tools."
            : availability === "model-only"
              ? "it is model-only and cannot be called by another tool."
              : "its tool exposure is unsupported.";
      return { block: true, reason: `Plan mode blocks tool '${event.toolName}' because ${reason}` };
    }
    if (!allowedToolNames.has(event.toolName)) {
      return {
        block: true,
        reason: workflowDesiredToolNames().has(event.toolName)
          ? `Plan mode blocks tool '${event.toolName}' because it was not available when the active Plan workflow froze its tool policy. Exit Plan mode, then start again after the tool is available.`
          : `Plan mode blocks tool '${event.toolName}' because it is not selected by the Plan policy. Exit Plan mode, then enable it with /plan tools or defaultPlanTools before starting again.`,
      };
    }
    if (event.toolName === "bash") {
      const command = readCommand(event.input);
      const blocked = findBlockedCommandSegment(command, settings.safeSubcommands, ctx.cwd);
      if (blocked !== undefined) {
        const normalized = hasNativeToolSource(calledTool)
          ? normalizeRgPathBraceExpansion(command, settings.safeSubcommands, ctx.cwd)
          : undefined;
        if (normalized !== undefined) {
          event.input.command = normalized;
          return;
        }
        return {
          block: true,
          reason: `Plan mode blocks bash commands outside its reviewed inspection policy or containing explicitly unsafe arguments.\nBlocked command: ${blocked}`,
        };
      }
    }
    if (event.toolName === "powershell") {
      const blocked = findBlockedPowerShellCommandSegment(readCommand(event.input), settings.safeSubcommands, ctx.cwd);
      if (blocked !== undefined) {
        return {
          block: true,
          reason: `Plan mode blocks PowerShell commands outside its reviewed inspection policy or containing explicitly unsafe syntax.\nBlocked command: ${blocked}`,
        };
      }
    }
  });

  pi.on("tool_execution_end", async (event, ctx) => {
    interaction.toolExecutionEnd(event.toolCallId, ctx);
    if (
      managedDraft(ctx) &&
      (event.toolName === "write" || event.toolName === "edit") &&
      draft.finish(event.toolCallId, event.isError, ctx.signal?.aborted === true)
    ) {
      await refreshDraftPreview(ctx, ctx.signal);
    }
  });

  pi.on("ui_prompt_start", (_event, ctx) => {
    interaction.promptChanged(true, ctx);
  });
  pi.on("ui_prompt_end", (_event, ctx) => {
    interaction.promptChanged(false, ctx);
  });

  pi.on("message_start", (event, ctx) => {
    if (
      state.enabled &&
      event.message.role === "user" &&
      [FINALIZE_PLAN_PROMPT, draftFinalizationPrompt(FINALIZE_PLAN_PROMPT)].includes(
        messageTextContent(event.message).trim(),
      )
    ) {
      if (interaction.route(ctx) === "questions") finalizationRequest.request(workflowGeneration);
      else finalizationRequest.reset();
    }
  });

  const contextEvent = planContextEvent();
  const fullTranscript = contextEvent === "context_with_system";

  function transformPlanContext(event: Pick<ContextEvent, "messages">, ctx: ExtensionContext) {
    resolvePendingWorkflowToolPolicy(ctx);
    resolveDraftAdmission(ctx);
    const activeImplementation = state.enabled ? undefined : state.activeImplementation;
    const result = implementationRetention.transformContext(event.messages, state);
    const branch = ctx.sessionManager.getBranch();
    const restorations = contextRestorations(branch);
    const persist = (type: string, record: unknown) => {
      try {
        pi.appendEntry(type, record);
      } catch (error) {
        ctx.abort();
        throw error;
      }
    };
    const expected = state.enabled ? "plan" : "normal";
    let messages = result.messages;
    if (state.enabled || modeContractsRelevant) {
      messages = restoreModeContext(
        messages,
        restorations,
        expected,
        publishedContract?.mode === expected ? publishedContract.id : undefined,
        (entry) => persist(CONTEXT_RESTORATION_TYPE, entry),
      );
    }
    if (activeImplementation) {
      messages = restoreImplementationContext(messages, restorations, activeImplementation, (entry) =>
        persist(CONTEXT_RESTORATION_TYPE, entry),
      );
    }
    const locate = fullTranscript
      ? createTranscriptBoundaryLocator(branch, (entry) => persist(CONTEXT_BOUNDARY_TYPE, entry))
      : undefined;
    const interacted = interaction.transformContext(messages, ctx, locate, fullTranscript);
    const withDraft = reconcileDraftContract(
      interacted,
      branch,
      draftAuthorization(ctx, branch),
      (entry) => persist(DRAFT_CONTRACT_TYPE, entry),
      locate,
      fullTranscript,
    );
    if (result.deliveredImplementation && !ctx.signal?.aborted) {
      const cleared = implementationRetention.contextDelivered(result.deliveredImplementation);
      if (cleared) clearActiveImplementation(cleared, ctx);
    }
    return { messages: withDraft as typeof event.messages };
  }
  if (fullTranscript) pi.on("context_with_system", transformPlanContext);
  else pi.on("context", transformPlanContext);

  pi.on("input", async (event, ctx) => {
    try {
      refreshStateForFirstPrompt(ctx);
      if (!startupReady(ctx)) return { action: "handled" };
    } catch (error) {
      if (!state.startupPending) throw error;
      return { action: "handled" };
    }
    const waitsForRuntimeAdmission =
      activeImplementationRuntimeApplication?.sessionManager === ctx.sessionManager ||
      pendingRuntimeAdmissionSession === ctx.sessionManager;
    const queuedInput = waitsForRuntimeAdmission
      ? {
          sessionManager: ctx.sessionManager,
          text: event.text,
          ...(event.images ? { images: [...event.images] } : {}),
          source: event.source,
        }
      : undefined;
    if (queuedInput) queuedRuntimeAdmissionInputs.push(queuedInput);
    const result = await applyPendingImplementationRuntime(ctx, true);
    if (result !== "ready") {
      if (result === "stale" && queuedInput) removeQueuedRuntimeAdmissionInput(queuedInput);
      return { action: "handled" };
    }
    if (queuedInput) return { action: "handled" };
  });

  pi.on("agent_start", (_event, ctx) => {
    if (currentSession !== ctx.sessionManager) return;
    if (state.startupPending) {
      try {
        if (!startupReady(ctx)) return;
        const admitted = { ...state, startupPending: undefined };
        statePersistence.persist(admitted, ctx.sessionManager.getBranch());
        state = admitted;
      } finally {
        if (state.startupPending) {
          ctx.abort();
          persistState();
        }
      }
    }
    if (pendingRuntimeAdmissionSession === ctx.sessionManager) {
      pendingRuntimeAdmissionSession = undefined;
    }
    const queuedInputs = takeQueuedRuntimeAdmissionInputs(ctx.sessionManager);
    for (const queued of queuedInputs) {
      pi.sendUserMessage(runtimeAdmissionInputContent(queued), {
        deliverAs: "followUp",
        expandPromptTemplates: queued.source !== "extension",
      });
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    if (event.messageType === "custom") {
      if (state.enabled && state.startupPending) refreshStateForFirstPrompt(ctx);
      return;
    }
    refreshStateForFirstPrompt(ctx);
    if (!state.enabled || !workflowMutex.isOwner(workflowOwner)) return;
    if (state.latestPlan || state.awaitingAction) {
      liveCompletion = undefined;
      invalidateReadyMenu();
      cancelDeferredFreshImplementation();
      readyPresentationIntent = undefined;
      state = {
        ...state,
        latestPlan: undefined,
        latestPlanSource: undefined,
        awaitingAction: false,
      };
      persistState();
      updateUi(ctx);
    }
  });

  pi.on("agent_end", async (event, ctx) => {
    if (!state.enabled || !workflowMutex.isOwner(workflowOwner)) return;

    const text = latestAssistantText(event.messages);
    const parsedPlan = managedDraft(ctx) ? { kind: "absent" as const } : parseProposedPlan(text);
    if (parsedPlan.kind !== "valid") {
      if (interaction.route(ctx) === "questions") {
        finalizationRequest.observeRunEnd(workflowGeneration, finalizationRunOutcome(event.messages));
      } else {
        finalizationRequest.reset();
      }
      if (parsedPlan.kind !== "absent") {
        ctx.ui.notify(invalidPlanMessage(parsedPlan.kind), "warning");
      }
      persistState();
      updateUi(ctx);
      return;
    }
    acceptCompletedPlan(parsedPlan.plan, "legacy_proposed_plan", ctx);
  });

  pi.on("agent_settled", async (_event, ctx) => {
    const settledImplementationId = implementationRetention.implementationSettled(state.activeImplementation);
    if (settledImplementationId) clearActiveImplementation(settledImplementationId, ctx);
    if (managedDraft(ctx) && draft.settle()) {
      const isCurrent = captureDraftOwner(ctx);
      await refreshDraftPreview(ctx);
      if (!isCurrent()) return;
    }

    if (interaction.route(ctx) !== "questions") finalizationRequest.reset();
    if (finalizationRequest.hasPendingRequest() && state.enabled && workflowMutex.isOwner(workflowOwner)) {
      if (!ctx.isIdle() || ctx.hasPendingMessages()) return;
      const action = finalizationRequest.settle(workflowGeneration);
      if (action === "retry") {
        if (sendPlanModeUserMessage(finalizePrompt(RETRY_FINALIZE_PLAN_PROMPT, ctx), ctx)) return;
        finalizationRequest.reset();
      }
      if (action === "failed") {
        ctx.ui.notify(
          "Plan finalization ended twice without a structured question or completed plan. Plan mode remains active; revise the plan or run /plan finalize again.",
          "warning",
        );
      }
    }

    const intent = readyPresentationIntent;
    if (!intent || !readyPresentationIsCurrent(intent)) return;
    if (!ctx.isIdle() || ctx.hasPendingMessages()) return;

    readyPresentationIntent = undefined;
    stagedFreshImplementation = undefined;
    try {
      if (intent.source === "legacy_proposed_plan") {
        pi.sendMessage(
          {
            customType: PROPOSED_PLAN_MESSAGE_TYPE,
            content: `**Proposed Plan**\n\n${intent.plan}`,
            display: true,
          },
          { triggerTurn: false },
        );
      }
      if (intent.showMenu && ctx.hasUI && completedPlanIsCurrent(intent)) {
        const controller = readyMenuController;
        await planActions.showReady(latestCommandContext ?? ctx, {
          signal: controller.signal,
          isCurrent: () => completedPlanIsCurrent(intent) && interaction.mode() === "questions",
        });
      }
      const request = stagedFreshImplementation;
      stagedFreshImplementation = undefined;
      if (request) armDeferredFreshImplementation(request);
    } catch (error: unknown) {
      stagedFreshImplementation = undefined;
      if (!isStaleExtensionContextError(error)) throw error;
    }
  });

  function enterPlanMode(
    ctx: ExtensionContext,
    candidate: Pick<PlanModeState, "selectedToolNames" | "selectedToolKeys"> = state,
  ) {
    if (!state.enabled && !allowModeTransition(ctx, "start Plan mode")) return false;
    bindWorkflowSessionIfNeeded(ctx);
    if (state.enabled) return workflowMutex.isOwner(workflowOwner);
    const owner = workflowMutex.acquire();
    if (!owner) return reportWorkflowBusy(ctx);
    workflowOwner = owner;

    const previousState = state;
    try {
      assertPlanModeHelperToolsAvailable(safeGetActiveTools());
      if (!publishModeContract("plan", ctx)) {
        releaseWorkflowOwner();
        return false;
      }
    } catch (error: unknown) {
      releaseWorkflowOwner();
      return reportHelperActivationFailure(ctx, error);
    }
    advanceWorkflowGeneration();
    try {
      modeContractsRelevant = true;
      const interactionMode = configuredRememberInteractionMode(settings)
        ? (interactionModeSaves.pending?.mode ?? settings.lastInteractionMode ?? "questions")
        : "questions";
      state = {
        ...state,
        enabled: true,
        draft:
          !toolPolicySelectionIsExplicit(candidate) && ctx.sessionManager.getSessionId?.()
            ? { version: 1, workflowId: randomUUID(), sessionId: ctx.sessionManager.getSessionId(), status: "pending" }
            : undefined,
        interactionMode,
        awaitingAction: false,
        savedPlan: undefined,
        activeImplementation: undefined,
        pendingImplementationRuntime: undefined,
        selectedToolNames: candidate.selectedToolNames,
        selectedToolKeys: candidate.selectedToolKeys,
      };
      beginWorkflowToolPolicy();
      applyPlanThinkingLevel();
      persistState();
      interaction.publish(ctx);
      updateUi(ctx);
      return true;
    } catch (error: unknown) {
      rollbackNewActivation(previousState, ctx);
      throw error;
    }
  }

  function enterPlanModeWithPrompt(prompt: string, ctx: ExtensionContext) {
    const previousState = state;
    const previousOwner = workflowOwner;
    const wasEnabled = state.enabled;
    if (!enterPlanMode(ctx)) return;
    if (!wasEnabled) {
      ctx.ui.notify(PLAN_ENABLED_NOTIFICATION, "info");
    }
    if (sendPlanModeUserMessage(prompt, ctx)) return;
    if (wasEnabled) return;
    rollbackNewActivation(previousState, ctx, previousOwner);
  }

  function exitPlanMode(ctx: ExtensionContext) {
    if (!allowModeTransition(ctx, "leave or clear Plan mode")) return false;
    const wasEnabled = state.enabled;
    if ((wasEnabled || modeContractsRelevant) && !publishModeContract("normal", ctx)) {
      return false;
    }
    advanceWorkflowGeneration();
    readyPresentationIntent = undefined;
    workflowAllowedToolNames = undefined;
    state = {
      ...state,
      enabled: false,
      startupPending: undefined,
      interactionMode: undefined,
      latestPlan: undefined,
      latestPlanSource: undefined,
      awaitingAction: false,
      savedPlan: undefined,
      activeImplementation: undefined,
      pendingImplementationRuntime: undefined,
      workflowToolPolicy: undefined,
      draft: undefined,
      manualThinkingLevel: undefined,
    };
    if (wasEnabled) {
      restoreThinkingLevel();
      state = { ...state, manualThinkingLevel: undefined };
    }
    persistState();
    updateUi(ctx);
    if (wasEnabled) releaseWorkflowOwner();
    return true;
  }

  function restoreModeContractTracking(branch: unknown[], restoredState: PlanModeState) {
    const latest = latestModeContract(branch);
    publishedContract = latest ? { mode: latest.mode, id: modeContractPublicationId(branch[latest.index]) } : undefined;
    modeContractsRelevant =
      hasModeContractArtifact(branch) ||
      contextRestorations(branch).some((entry) => entry.kind === "mode") ||
      restoredState.enabled ||
      restoredState.savedPlan !== undefined ||
      restoredState.activeImplementation !== undefined ||
      restoredState.pendingImplementationRuntime !== undefined;
  }

  function publishModeContract(mode: PlanModeContract, ctx: ExtensionContext) {
    if (publishedContract?.mode === mode) return true;
    const id = randomUUID();
    const { role: _role, timestamp: _timestamp, ...message } = createModeContractMessage(mode, Date.now(), id);
    try {
      pi.sendMessage(message, { triggerTurn: false });
      publishedContract = { mode, id };
      modeContractsRelevant = true;
      return true;
    } catch (error: unknown) {
      const detail = safeTerminalText(error instanceof Error ? error.message : String(error));
      const notification = `Unable to publish the ${mode === "plan" ? "Plan" : "Normal"} mode contract: ${detail}`;
      if (!ctx.hasUI) throw new Error(notification, { cause: error });
      ctx.ui.notify(notification, "error");
      return false;
    }
  }

  function sendPlanModeUserMessage(message: string, ctx: ExtensionContext) {
    try {
      if (ctx.isIdle()) pi.sendUserMessage(message);
      else pi.sendUserMessage(message, { deliverAs: "followUp" });
      return true;
    } catch (error: unknown) {
      const detail = safeTerminalText(error instanceof Error ? error.message : String(error));
      ctx.ui.notify(`Unable to send Plan-mode message: ${detail}`, "error");
      return false;
    }
  }

  function acceptCompletedPlan(plan: string, source: PlanCompletionSource, ctx: ExtensionContext) {
    const normalized = validatePlanText(plan);
    if (!normalized.ok) {
      ctx.ui.notify(`Proposed plan is not ready: ${normalized.error}.`, "warning");
      persistState();
      updateUi(ctx);
      return;
    }
    finalizationRequest.satisfy();
    if (
      state.enabled &&
      state.awaitingAction &&
      state.latestPlan === normalized.plan &&
      state.latestPlanSource === source
    ) {
      return;
    }
    liveCompletion = undefined;
    invalidateReadyMenu();
    state = {
      ...state,
      latestPlan: normalized.plan,
      latestPlanSource: source,
      awaitingAction: true,
    };
    const showMenu = interaction.mode() === "questions";
    readyPresentationIntent =
      showMenu || source === "legacy_proposed_plan"
        ? {
            nonce: ++nextReadyPresentationNonce,
            plan: normalized.plan,
            source,
            showMenu,
          }
        : undefined;
    persistState();
    updateUi(ctx);
  }

  function invalidateReadyMenu() {
    readyMenuController.abort(new DOMException("Plan presentation superseded", "AbortError"));
    readyMenuController = new AbortController();
  }

  function completedPlanIsCurrent(intent: ReadyPresentationIntent) {
    return (
      state.enabled &&
      workflowMutex.isOwner(workflowOwner) &&
      state.awaitingAction &&
      state.latestPlan === intent.plan &&
      state.latestPlanSource === intent.source
    );
  }

  function readyPresentationIsCurrent(intent: ReadyPresentationIntent) {
    return completedPlanIsCurrent(intent) && readyPresentationIntent?.nonce === intent.nonce;
  }

  function togglePlanMode(ctx: ExtensionContext) {
    if (state.enabled) {
      const notification = planModeDisableNotification();
      if (exitPlanMode(ctx)) ctx.ui.notify(notification, "info");
      return;
    }
    if (savedPlanBlocksNewWorkflow(ctx, state.savedPlan !== undefined)) return;
    if (enterPlanMode(ctx)) {
      ctx.ui.notify(PLAN_ENABLED_NOTIFICATION, "info");
    }
  }

  function planModeDisableNotification() {
    return state.activeImplementation
      ? "Active implementation plan cleared."
      : state.savedPlan
        ? "Saved plan cleared."
        : state.latestPlan
          ? "Plan mode disabled. Proposed plan discarded."
          : "Plan mode disabled.";
  }

  function requestFinalPlan(ctx: ExtensionContext) {
    if (!state.enabled) {
      ctx.ui.notify("Plan mode is not active. Use /plan first.", "warning");
      return;
    }
    const route = interaction.route(ctx);
    if (!route) {
      ctx.ui.notify(INTERACTION_BLOCKED, "error");
      return;
    }
    const prompt = route === "discussion" ? DISCUSSION_FINALIZE_PLAN_PROMPT : FINALIZE_PLAN_PROMPT;
    if (route === "questions" && ctx.isIdle()) finalizationRequest.request(workflowGeneration);
    else finalizationRequest.reset();
    if (!sendPlanModeUserMessage(finalizePrompt(prompt, ctx), ctx)) finalizationRequest.reset();
  }

  function savePlanForLater(ctx: ExtensionContext) {
    const plan = state.enabled ? state.latestPlan : undefined;
    if (!plan) {
      const message = "No completed plan is available to save.";
      if (!ctx.hasUI) throw new Error(message);
      ctx.ui.notify(message, "warning");
      return;
    }
    const source = state.latestPlanSource ?? "legacy_proposed_plan";
    if (!allowModeTransition(ctx, "save the plan and leave Plan mode")) return;

    if (!publishModeContract("normal", ctx)) return;
    advanceWorkflowGeneration();
    readyPresentationIntent = undefined;
    workflowAllowedToolNames = undefined;
    state = {
      ...state,
      enabled: false,
      interactionMode: undefined,
      latestPlan: undefined,
      latestPlanSource: undefined,
      awaitingAction: false,
      savedPlan: { plan, source },
      activeImplementation: undefined,
      pendingImplementationRuntime: undefined,
      workflowToolPolicy: undefined,
      draft: undefined,
      manualThinkingLevel: undefined,
    };
    restoreThinkingLevel();
    state = { ...state, manualThinkingLevel: undefined };
    persistState();
    updateUi(ctx);
    releaseWorkflowOwner();
    ctx.ui.notify("Plan saved for later. Plan mode disabled.", "info");
  }

  async function startFreshImplementation(
    ctx: ExtensionContext,
    menuIsCurrent: () => boolean,
    runtime: ImplementationRuntimeSelection | undefined,
    timing: FreshImplementationTiming,
  ) {
    const retention = configuredImplementationPlanRetention(settings);
    if (timing === "immediate") {
      await startFreshImplementationFromState(ctx, {
        getState: () => state,
        menuIsCurrent,
        retention,
        stateEntryType: STATE_ENTRY_TYPE,
        runtime,
      });
      return;
    }

    const initialState = state;
    const savedPlan = initialState.enabled ? undefined : initialState.savedPlan;
    const plan = initialState.enabled ? initialState.latestPlan : savedPlan?.plan;
    const source = initialState.enabled ? initialState.latestPlanSource : savedPlan?.source;
    if (!plan || !source || !menuIsCurrent()) return;
    stagedFreshImplementation = {
      ctx,
      sourceSession: ctx.sessionManager,
      menuGeneration,
      workflowGeneration,
      workflowOwner,
      enabled: initialState.enabled,
      plan,
      source,
      savedPlan,
      retention,
      runtime: runtime
        ? {
            ...(runtime.model ? { model: { ...runtime.model } } : {}),
            ...(runtime.thinkingLevel ? { thinkingLevel: runtime.thinkingLevel } : {}),
          }
        : undefined,
      menuIsCurrent,
    };
  }

  function armDeferredFreshImplementation(request: DeferredFreshImplementation) {
    deferredFreshHandoff.schedule(
      async (taskIsCurrent) => {
        const isCurrent = () => taskIsCurrent() && deferredFreshImplementationIsCurrent(request);
        if (!isCurrent()) return;
        await startFreshImplementationFromState(request.ctx, {
          getState: () => state,
          menuIsCurrent: isCurrent,
          retention: request.retention,
          stateEntryType: STATE_ENTRY_TYPE,
          runtime: request.runtime,
        });
      },
      (error) => {
        if (!deferredFreshImplementationIsCurrent(request)) return;
        try {
          request.ctx.ui.notify(
            `Unable to start the deferred fresh implementation: ${terminalErrorDetail(error)}`,
            "error",
          );
        } catch {}
      },
    );
  }

  function deferredFreshImplementationIsCurrent(request: DeferredFreshImplementation) {
    if (
      currentSession !== request.sourceSession ||
      menuGeneration !== request.menuGeneration ||
      workflowGeneration !== request.workflowGeneration ||
      workflowOwner !== request.workflowOwner ||
      !request.menuIsCurrent() ||
      state.enabled !== request.enabled
    ) {
      return false;
    }
    return request.enabled
      ? workflowMutex.isOwner(request.workflowOwner) &&
          state.latestPlan === request.plan &&
          state.latestPlanSource === request.source
      : state.savedPlan === request.savedPlan;
  }

  function cancelDeferredFreshImplementation() {
    stagedFreshImplementation = undefined;
    deferredFreshHandoff.cancel();
  }

  async function startImplementation(ctx: ExtensionContext) {
    const savedPlan = state.enabled ? undefined : state.savedPlan;
    const initialPlan = state.enabled ? state.latestPlan : savedPlan?.plan;
    if (!initialPlan) {
      ctx.ui.notify("Plan mode disabled. No proposed plan is available to implement.", "warning");
      return;
    }
    if (!allowModeTransition(ctx, "start plan implementation")) return;
    if (savedPlan) {
      const sessionGeneration = menuGeneration;
      const planWorkflowGeneration = workflowGeneration;
      const isCurrent = () =>
        sessionGeneration === menuGeneration &&
        planWorkflowGeneration === workflowGeneration &&
        !menuController.signal.aborted &&
        !state.enabled &&
        state.savedPlan === savedPlan;
      if (!(await preflightSavedPlanImplementation(ctx, isCurrent))) return;
      if (!allowModeTransition(ctx, "start plan implementation")) return;
    }
    const plan = state.enabled ? state.latestPlan : savedPlan?.plan;
    const source = (state.enabled ? state.latestPlanSource : savedPlan?.source) ?? "legacy_proposed_plan";
    if (!plan) return;

    const previousState = state;
    const previousIntent = readyPresentationIntent;
    const wasEnabled = state.enabled;
    if (!publishModeContract("normal", ctx)) return;
    advanceWorkflowGeneration();
    const retention = configuredImplementationPlanRetention(settings);
    const usesConversationHistory = retention === "clear-on-start";
    readyPresentationIntent = undefined;
    workflowAllowedToolNames = undefined;
    state = {
      ...state,
      enabled: false,
      interactionMode: undefined,
      latestPlan: undefined,
      latestPlanSource: undefined,
      awaitingAction: false,
      savedPlan: undefined,
      pendingImplementationRuntime: undefined,
      activeImplementation: usesConversationHistory
        ? undefined
        : {
            id: randomUUID(),
            plan,
            source,
            startedAt: Date.now(),
            retention,
          },
      workflowToolPolicy: undefined,
      draft: undefined,
      manualThinkingLevel: undefined,
    };
    if (wasEnabled) {
      restoreThinkingLevel();
      state = { ...state, manualThinkingLevel: undefined };
    }
    persistState();
    updateUi(ctx);

    const handoff = usesConversationHistory
      ? wasEnabled
        ? formatHistoryImplementationPrompt()
        : formatTransferredPlanPrompt(plan, false)
      : formatImplementationHandoff(plan);
    const sent = sendPlanModeUserMessage(handoff, ctx);
    if (!sent) {
      state = previousState;
      if (managedDraft(ctx) && state.draft) draft.bind(state.draft);
      readyPresentationIntent = previousIntent;
      if (wasEnabled) {
        restoreWorkflowToolPolicy(state.workflowToolPolicy);
        publishModeContract("plan", ctx);
        interaction.publish(ctx);
        applyPlanThinkingLevel();
      }
      persistState();
      updateUi(ctx);
      return;
    }
    if (wasEnabled) releaseWorkflowOwner();
  }

  function clearActiveImplementation(id: string, ctx: ExtensionContext) {
    if (state.activeImplementation?.id !== id) return false;
    advanceWorkflowGeneration();
    state = { ...state, activeImplementation: undefined };
    persistState();
    updateUi(ctx);
    return true;
  }

  async function exportPlan(
    ctx: ExtensionContext,
    path: string | undefined,
    signal: AbortSignal,
    isCurrent: () => boolean,
  ) {
    const exitsReadyPlan = state.enabled && Boolean(state.latestPlan?.trim());
    if (exitsReadyPlan && !allowModeTransition(ctx, "export the ready plan and leave Plan mode")) {
      return false;
    }
    return planExports.export(path, ctx, signal, () => {
      return isCurrent() && (!exitsReadyPlan || ctx.isIdle());
    });
  }

  async function showLaunchMenu(ctx: ExtensionContext, initialScreen: "main" | "tools" = "main") {
    const lifecycle = captureMenuLifecycle();
    if (!lifecycle.isCurrent() || lifecycle.signal.aborted) return;
    const ui = await loadInteractiveUi();
    if (!lifecycle.isCurrent() || lifecycle.signal.aborted) return;
    const tools = selectableTools();
    const activeToolNames = new Set(safeGetActiveTools());
    const initialSelectedNames = snapshotPlanModeSelectedNames(tools, toolSelectionSnapshot());
    const retainsInactiveSelection =
      state.selectedToolNames !== undefined ||
      state.selectedToolKeys !== undefined ||
      settings.defaultPlanTools !== undefined;
    const retainedInactiveNames = retainsInactiveSelection ? initialSelectedNames : new Set<string>();
    const registeredNames = new Set(tools.map((tool) => tool.name));
    const pendingNames = Array.from(retainedInactiveNames).filter((name) => !registeredNames.has(name));
    function launchSelection(names: string[]) {
      const available = new Set(filterAvailableSelectedToolNames(names, tools, activeToolNames));
      return new Set(names.filter((name) => available.has(name) || retainedInactiveNames.has(name)));
    }
    await ui.showPlanLaunchMenu(ctx, {
      statusText: planModeHelperToolsAvailable(safeGetActiveTools())
        ? "Status: Off — visible Plan helpers stay inactive until /plan starts."
        : "Status: Off — required Plan helpers are unavailable under the active tool policy.",
      initialScreen,
      getSelectedNames: () => {
        const names = snapshotPlanModeSelectedNames(tools, toolSelectionSnapshot());
        return ctx.mode === "tui" ? launchSelection([...names]) : names;
      },
      toolSummary: (selectedNames) => {
        const allowed = tools
          .filter(
            (tool) =>
              planModeToolAvailability(tool, activeToolNames) === "available" &&
              selectedNames.has(tool.name) &&
              canSelectToolInPlanMode(tool),
          )
          .map((tool) => tool.name);
        const pending = pendingNames.filter((name) => selectedNames.has(name)).map(terminalToolName);
        const visiblePending = pending.slice(0, 3);
        const pendingSuffix =
          pending.length > visiblePending.length ? `, +${pending.length - visiblePending.length} more` : "";
        return [
          `Plan policy will allow: ${allowed.length > 0 ? allowed.join(", ") : "none"}.`,
          ...(pending.length > 0 ? [`Pending registration: ${visiblePending.join(", ")}${pendingSuffix}.`] : []),
        ].join(" ");
      },
      tools: [
        ...tools.map((tool) => {
          return {
            name: tool.name,
            ...planModeToolSelection(tool, activeToolNames, retainedInactiveNames.has(tool.name)),
          };
        }),
        ...pendingNames.map((name) => {
          const label = terminalToolName(name);
          return {
            name,
            label,
            description: "pending registration · Retained and resolved before the first Plan request",
            searchText: `${label} pending registration retained first Plan request`,
            disabled: true,
            disabledReason:
              "Not registered yet; Plan mode will not activate it and will resolve it before the first request",
          };
        }),
      ],
      ...lifecycle,
      start: (signal) => {
        if (signal.aborted || !lifecycle.isCurrent()) return;
        if (enterPlanMode(ctx)) {
          ctx.ui.notify(PLAN_ENABLED_NOTIFICATION, "info");
        }
      },
      startWithTools: (names, signal) => {
        if (signal.aborted || !lifecycle.isCurrent()) return;
        const selectedToolNames = Array.from(launchSelection(names));
        if (enterPlanMode(ctx, { selectedToolNames, selectedToolKeys: undefined })) {
          ctx.ui.notify("Plan mode enabled with the selected tools.", "info");
        }
      },
      settings: (signal) => showSettings(ctx, signal, lifecycle.isCurrent),
    });
  }

  async function showActivePlanMenu(ctx: ExtensionContext) {
    if (!ctx.hasUI) {
      ctx.ui.notify(planStatusText(), "info");
      return;
    }
    const lifecycle = captureMenuLifecycle();
    if (!lifecycle.isCurrent() || lifecycle.signal.aborted) return;
    const ui = await loadInteractiveUi();
    if (!lifecycle.isCurrent() || lifecycle.signal.aborted) return;
    await ui.showActiveImplementationMenu(ctx, {
      statusText: planStatusText(),
      getExportDestination: () => planExports.getDestination(ctx),
      signal: lifecycle.signal,
      isCurrent: lifecycle.isCurrent,
      show: () => showStoredPlan(pi, ctx, state),
      exportPlan: (path, signal) => planExports.export(path, ctx, signal, lifecycle.isCurrent),
      settings: (signal) => showSettings(ctx, signal, lifecycle.isCurrent),
      startNew: () => {
        if (enterPlanMode(ctx)) {
          ctx.ui.notify(PLAN_ENABLED_NOTIFICATION, "info");
        }
      },
      clear: () => {
        if (exitPlanMode(ctx)) ctx.ui.notify("Active implementation plan cleared.", "info");
      },
    });
  }

  async function showSettings(ctx: ExtensionContext, signal: AbortSignal, isCurrent: () => boolean) {
    if (!isCurrent() || signal.aborted) return false;
    const ui = await loadInteractiveUi();
    if (!isCurrent() || signal.aborted) return false;
    const result = await ui.showPlanModeSettings(ctx, {
      tools: selectableTools(),
      activeToolNames: safeGetActiveTools(),
      signal,
      isCurrent,
      settingsPath: dependencies.settingsPath,
      updateSettings: dependencies.updateSettings ?? updatePlanModeSettings,
      startupToggleShortcut,
      startupInteractionShortcut: interaction.registeredShortcut(),
      activeInteractionMode: state.enabled ? interaction.mode() : undefined,
      onSaved: (saved) => {
        if (!isCurrent()) return;
        settingsReadRevision += 1;
        settings = saved;
        updatePlanPane(ctx);
        if (settingsWatch) schedulePlanModeSettingsReload(menuGeneration);
      },
      ...(dependencies.readSettings
        ? { readSettings: async () => dependencies.readSettings?.() ?? { kind: "missing" } }
        : {}),
    });
    return result.kind === "closed" && "reason" in result && result.reason === "close";
  }

  function allowModeTransition(ctx: ExtensionContext, action: string) {
    if (ctx.isIdle()) return true;
    const message = `Cannot ${action} while an agent run is active. Wait for the run to settle, then retry.`;
    if (!ctx.hasUI) throw new Error(message);
    ctx.ui.notify(message, "warning");
    return false;
  }

  function advanceWorkflowGeneration() {
    liveCompletion = undefined;
    planPane.reset();
    draft.reset();
    interaction.reset();
    invalidateReadyMenu();
    cancelDeferredFreshImplementation();
    workflowGeneration += 1;
    pendingWorkflowToolPolicy = undefined;
    finalizationRequest.reset();
  }

  function finalizationRunOutcome(messages: unknown): FinalizationRunOutcome {
    const stopReason = latestAssistantStopReason(messages);
    if (stopReason === undefined || stopReason === "stop") return "normal";
    if (stopReason === "aborted") return "cancelled";
    return "error";
  }

  function captureMenuLifecycle() {
    const sessionGeneration = menuGeneration;
    const planWorkflowGeneration = workflowGeneration;
    const owner = workflowOwner;
    const controller = menuController;
    return {
      signal: controller.signal,
      isCurrent: () =>
        sessionGeneration === menuGeneration &&
        planWorkflowGeneration === workflowGeneration &&
        !controller.signal.aborted &&
        (!state.enabled || workflowMutex.isOwner(owner)),
    };
  }

  function planModePolicyToolNames() {
    if (state.enabled) return workflowAllowedToolNames ?? [];
    return computePlanModePolicyToolNames();
  }

  function workflowDesiredToolNames() {
    const policy = state.workflowToolPolicy;
    if (!state.enabled || !policy) return new Set<string>();
    return new Set(policy.kind === "automatic" ? automaticPlanModeToolNames() : (policy.desiredNames ?? []));
  }

  function managedDraft(ctx: ExtensionContext) {
    return (
      state.enabled &&
      !shutdownStarted &&
      currentSession === ctx.sessionManager &&
      state.workflowToolPolicy?.kind === "automatic" &&
      state.draft?.status === "active" &&
      state.draft.sessionId === ctx.sessionManager.getSessionId?.()
    );
  }

  function captureDraftOwner(ctx: ExtensionContext) {
    const lifecycle = captureMenuLifecycle();
    const session = ctx.sessionManager;
    const identity = managedDraft(ctx) ? state.draft : undefined;
    return () =>
      Boolean(
        identity &&
          !shutdownStarted &&
          currentSession === session &&
          state.enabled &&
          state.draft === identity &&
          lifecycle.isCurrent() &&
          workflowMutex.isOwner(workflowOwner),
      );
  }

  function resolveDraftAdmission(ctx: ExtensionContext) {
    const identity = state.draft;
    if (
      !state.enabled ||
      identity?.status !== "pending" ||
      state.workflowToolPolicy?.resolved !== true ||
      currentSession !== ctx.sessionManager ||
      identity.sessionId !== ctx.sessionManager.getSessionId?.() ||
      !workflowMutex.isOwner(workflowOwner)
    )
      return;
    const active = new Set(safeGetActiveTools());
    const tools = safeGetAllTools();
    const admitted =
      state.workflowToolPolicy.kind === "automatic" &&
      workflowAllowedToolNames?.includes("read") &&
      DRAFT_TOOL_NAMES.every((name) =>
        isActiveNativeDraftTool(
          tools.find((tool) => tool.name === name),
          active,
        ),
      ) &&
      draft.bind(identity);
    const previousState = state;
    state = { ...state, draft: admitted ? { ...identity, status: "active" } : undefined };
    try {
      persistState();
    } catch (error) {
      state = previousState;
      draft.rollbackAdmission();
      throw error;
    }
    updateUi(ctx);
  }

  function draftAuthorization(ctx: ExtensionContext, branch: readonly unknown[]): DraftAuthorization | undefined {
    if (!state.enabled || currentSession !== ctx.sessionManager || !workflowMutex.isOwner(workflowOwner)) return;
    if (!managedDraft(ctx)) {
      const forkedDraft = state.draft && state.draft.sessionId !== ctx.sessionManager.getSessionId?.();
      return forkedDraft || hasHistoricalDraftGrant(branch) ? { kind: "read-only" } : undefined;
    }
    const path = draft.path();
    return path ? { kind: "managed", path } : { kind: "unavailable" };
  }

  function finalizePrompt(prompt: string, ctx: ExtensionContext) {
    return managedDraft(ctx) ? draftFinalizationPrompt(prompt) : prompt;
  }

  async function refreshDraftPreview(ctx: ExtensionContext, signal?: AbortSignal) {
    if (ctx.mode !== "tui" || !ctx.hasUI || !managedDraft(ctx)) return;
    const isCurrent = captureDraftOwner(ctx);
    if ((await draft.refresh(ctx.cwd, isCurrent, signal)) && isCurrent()) updatePlanPane(ctx);
  }

  function beginWorkflowToolPolicy() {
    const kind = toolPolicySelectionIsExplicit() ? "explicit" : "automatic";
    const desiredNames = desiredPlanModeToolNames();
    const allowedNames = resolvePlanModePolicyToolNames(desiredNames);
    const policy: PlanModeWorkflowToolPolicy = {
      kind,
      ...(kind === "explicit" ? { desiredNames } : {}),
      allowedNames,
      resolved: false,
    };
    state = { ...state, workflowToolPolicy: policy };
    pendingWorkflowToolPolicy = { generation: workflowGeneration, mode: "resolve" };
    workflowAllowedToolNames = allowedNames;
  }

  function resolvePendingWorkflowToolPolicy(ctx: ExtensionContext) {
    const pending = pendingWorkflowToolPolicy;
    if (!pending) return;
    if (pending.generation !== workflowGeneration || !state.enabled || !workflowMutex.isOwner(workflowOwner)) {
      pendingWorkflowToolPolicy = undefined;
      return;
    }
    const policy = state.workflowToolPolicy;
    const expectedResolved = pending.mode === "revalidate";
    if (!policy || policy.resolved !== expectedResolved) {
      pendingWorkflowToolPolicy = undefined;
      return;
    }
    const allowedNames =
      pending.mode === "resolve" ? resolveWorkflowToolPolicy(policy) : revalidateFrozenWorkflowToolPolicy(policy);
    const policyChanged = !policy.resolved || !arrayEquals(policy.allowedNames, allowedNames);
    workflowAllowedToolNames = allowedNames;
    state = {
      ...state,
      workflowToolPolicy: { ...policy, allowedNames, resolved: true },
    };
    pendingWorkflowToolPolicy = undefined;
    if (policyChanged) persistState();
    updateUi(ctx);
  }

  function toolPolicySelectionIsExplicit(
    selection: Pick<PlanModeState, "selectedToolNames" | "selectedToolKeys"> = state,
  ) {
    return (
      selection.selectedToolNames !== undefined ||
      selection.selectedToolKeys !== undefined ||
      settings.defaultPlanTools !== undefined
    );
  }

  function desiredPlanModeToolNames() {
    const tools = availablePlanPolicyTools();
    return Array.from(snapshotPlanModeSelectedNames(tools, toolSelectionSnapshot()));
  }

  function automaticPlanModeToolNames() {
    return Array.from(snapshotPlanModeSelectedNames(availablePlanPolicyTools(), {}));
  }

  function resolveWorkflowToolPolicy(policy: PlanModeWorkflowToolPolicy) {
    return resolvePlanModePolicyToolNames(
      policy.kind === "automatic" ? automaticPlanModeToolNames() : (policy.desiredNames ?? []),
    );
  }

  function revalidateFrozenWorkflowToolPolicy(policy: PlanModeWorkflowToolPolicy) {
    const currentlyAllowed = new Set(
      policy.kind === "automatic"
        ? resolvePlanModePolicyToolNames(automaticPlanModeToolNames())
        : resolvePlanModePolicyToolNames(policy.allowedNames),
    );
    return policy.allowedNames.filter((name) => currentlyAllowed.has(name));
  }

  function restoreWorkflowToolPolicy(policy: PlanModeWorkflowToolPolicy | undefined) {
    let nextPolicy: PlanModeWorkflowToolPolicy;
    if (!policy) {
      const kind = toolPolicySelectionIsExplicit() ? "explicit" : "automatic";
      const desiredNames = desiredPlanModeToolNames();
      nextPolicy = {
        kind,
        ...(kind === "explicit" ? { desiredNames } : {}),
        allowedNames: resolvePlanModePolicyToolNames(desiredNames),
        resolved: true,
      };
    } else if (policy.resolved) {
      nextPolicy = policy;
    } else {
      nextPolicy = {
        ...policy,
        allowedNames: resolveWorkflowToolPolicy(policy),
      };
    }
    state = { ...state, workflowToolPolicy: nextPolicy };
    workflowAllowedToolNames = nextPolicy.resolved
      ? revalidateFrozenWorkflowToolPolicy(nextPolicy)
      : nextPolicy.allowedNames;
    pendingWorkflowToolPolicy = {
      generation: workflowGeneration,
      mode: nextPolicy.resolved ? "revalidate" : "resolve",
    };
    return !workflowToolPoliciesEqual(policy, nextPolicy);
  }

  function workflowToolPoliciesEqual(left: PlanModeWorkflowToolPolicy | undefined, right: PlanModeWorkflowToolPolicy) {
    return (
      left?.kind === right.kind &&
      left.resolved === right.resolved &&
      arrayEquals(left.allowedNames, right.allowedNames) &&
      arrayEquals(left.desiredNames ?? [], right.desiredNames ?? [])
    );
  }

  function arrayEquals(left: readonly string[], right: readonly string[]) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }

  function computePlanModePolicyToolNames() {
    return resolvePlanModePolicyToolNames(desiredPlanModeToolNames());
  }

  function resolvePlanModePolicyToolNames(desiredNames: readonly string[]) {
    const selectedNames = new Set(desiredNames);
    return availablePlanPolicyTools()
      .filter((tool) => selectedNames.has(tool.name) && canSelectToolInPlanMode(tool))
      .map((tool) => tool.name);
  }

  function toolSelectionSnapshot() {
    return {
      selectedToolNames: state.selectedToolNames,
      selectedToolKeys: state.selectedToolKeys,
      defaultPlanTools: settings.defaultPlanTools,
    };
  }

  function selectableTools() {
    return safeGetAllTools()
      .filter((tool) => tool.name !== PLAN_MODE_QUESTION_TOOL_NAME && tool.name !== PLAN_MODE_COMPLETE_TOOL_NAME)
      .sort(compareTools);
  }

  function availablePlanPolicyTools() {
    const activeNames = new Set(safeGetActiveTools());
    return selectableTools().filter((tool) => planModeToolAvailability(tool, activeNames) === "available");
  }

  function safeGetAllTools() {
    try {
      return pi.getAllTools();
    } catch {
      return [];
    }
  }

  function runtimeAdmissionIsPending(sessionManager: ExtensionContext["sessionManager"]) {
    return (
      activeImplementationRuntimeApplication?.sessionManager === sessionManager ||
      pendingRuntimeAdmissionSession === sessionManager ||
      queuedRuntimeAdmissionInputs.some((queued) => queued.sessionManager === sessionManager)
    );
  }

  function takeQueuedRuntimeAdmissionInputs(sessionManager: ExtensionContext["sessionManager"]) {
    const matching: QueuedRuntimeAdmissionInput[] = [];
    const remaining: QueuedRuntimeAdmissionInput[] = [];
    for (const queued of queuedRuntimeAdmissionInputs) {
      if (queued.sessionManager === sessionManager) matching.push(queued);
      else remaining.push(queued);
    }
    queuedRuntimeAdmissionInputs = remaining;
    return matching;
  }

  function removeQueuedRuntimeAdmissionInput(queuedInput: QueuedRuntimeAdmissionInput) {
    const index = queuedRuntimeAdmissionInputs.indexOf(queuedInput);
    if (index >= 0) queuedRuntimeAdmissionInputs.splice(index, 1);
  }

  function runtimeAdmissionInputContent(queued: QueuedRuntimeAdmissionInput) {
    return queued.images?.length ? [{ type: "text" as const, text: queued.text }, ...queued.images] : queued.text;
  }

  function startupReady(ctx: ExtensionContext) {
    if (!state.startupPending) return true;
    if (state.enabled) {
      if (workflowMutex.isOwner(workflowOwner) && planModeHelperToolsAvailable(safeGetActiveTools())) return true;
      rollbackNewActivation({ enabled: false, awaitingAction: false, startupPending: true }, ctx);
    }
    ctx.ui.notify(STARTUP_BLOCKED_MESSAGE, "error");
    return false;
  }

  function refreshStateForFirstPrompt(ctx: ExtensionContext) {
    if (!newSessionSetup) return;
    const announcePlan = newSessionSetup === "announce-plan";
    newSessionSetup = undefined;
    implementationRetention.reset();
    const branch = ctx.sessionManager.getBranch();
    if (
      state.startupPending &&
      !branch.some((entry) => entry.type === "custom" && entry.customType === STATE_ENTRY_TYPE)
    ) {
      return;
    }
    const restoredState = restorePlanModeState(branch, STATE_ENTRY_TYPE);
    statePersistence.restore(restoredState);
    restoreModeContractTracking(branch, restoredState);
    if (!installRestoredState(restoredState, ctx, true)) return;
    implementationRetention.restore(state.activeImplementation);
    updateUi(ctx);
    if (announcePlan && state.enabled && state.startupPending) ctx.ui.notify(PLAN_ENABLED_NOTIFICATION, "info");
  }

  async function applyPendingImplementationRuntime(
    ctx: ExtensionContext,
    holdForAdmission = false,
  ): Promise<ImplementationRuntimeApplicationResult> {
    const session = ctx.sessionManager;
    const activeApplication = activeImplementationRuntimeApplication;
    if (activeApplication?.sessionManager === session) {
      if (holdForAdmission) activeApplication.holdForAdmission = true;
      return activeApplication.completion;
    }

    const intent = state.enabled ? undefined : state.pendingImplementationRuntime;
    if (!intent) return "ready";
    const generation = menuGeneration;
    const isCurrent = () =>
      currentSession === session && generation === menuGeneration && !menuController.signal.aborted;
    const notifyCurrent = (message: string) => {
      if (!isCurrent()) return;
      try {
        ctx.ui.notify(message, "warning");
      } catch {}
    };
    let application!: ActiveImplementationRuntimeApplication;
    const completion = Promise.resolve()
      .then(async (): Promise<ImplementationRuntimeApplicationResult> => {
        if (!isCurrent()) return "stale";
        const pendingState = state;
        const previousThinkingLevel = pi.getThinkingLevel();

        const applyThinking = () => {
          if (!intent.thinkingLevel) return;
          try {
            pi.setThinkingLevel(intent.thinkingLevel);
            const effectiveLevel = pi.getThinkingLevel();
            if (effectiveLevel !== intent.thinkingLevel) {
              notifyCurrent(
                `Implementation thinking ${intent.thinkingLevel} is unsupported by the destination model; Pi is using ${effectiveLevel}.`,
              );
            }
          } catch (error: unknown) {
            notifyCurrent(
              `Implementation thinking ${intent.thinkingLevel} could not be applied: ${safeTerminalText(error instanceof Error ? error.message : String(error))}. The destination default will continue.`,
            );
          }
        };

        if (intent.model) {
          let model: ReturnType<ExtensionContext["modelRegistry"]["find"]>;
          let resolutionFailed = false;
          try {
            model = ctx.modelRegistry.find(intent.model.provider, intent.model.modelId);
          } catch (error: unknown) {
            notifyCurrent(
              `Implementation model ${terminalModelReference(intent.model)} could not be resolved: ${safeTerminalText(error instanceof Error ? error.message : String(error))}. The destination default model will continue.`,
            );
            resolutionFailed = true;
            model = undefined;
          }
          if (!model && !resolutionFailed) {
            notifyCurrent(
              `Implementation model ${terminalModelReference(intent.model)} is no longer available. The destination default model will continue.`,
            );
          }
          if (model) {
            let authenticated = false;
            try {
              const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
              if (!isCurrent()) return "stale";
              if (auth.ok) authenticated = true;
              else {
                notifyCurrent(
                  `Implementation model ${terminalModelReference(intent.model)} could not be authenticated: ${safeTerminalText(auth.error)}. The destination default model will continue.`,
                );
              }
            } catch (error: unknown) {
              notifyCurrent(
                `Implementation model ${terminalModelReference(intent.model)} could not be authenticated: ${safeTerminalText(error instanceof Error ? error.message : String(error))}. The destination default model will continue.`,
              );
            }
            if (!isCurrent()) return "stale";
            if (authenticated) {
              let applied = false;
              let applicationFailed = false;
              application.drainOnShutdown = true;
              try {
                try {
                  applied = await pi.setModel(model);
                } catch (error: unknown) {
                  applicationFailed = true;
                  notifyCurrent(
                    `Implementation model ${terminalModelReference(intent.model)} could not be applied: ${safeTerminalText(error instanceof Error ? error.message : String(error))}. The destination default model will continue.`,
                  );
                }
              } finally {
                application.drainOnShutdown = false;
              }
              if (!isCurrent()) return "stale";
              if (!applied && !applicationFailed) {
                notifyCurrent(
                  `Implementation model ${terminalModelReference(intent.model)} could not be applied after authentication changed. The destination default model will continue.`,
                );
              }
            }
          }
        }
        if (!isCurrent()) return "stale";
        applyThinking();
        if (!isCurrent()) return "stale";

        state = { ...state, pendingImplementationRuntime: undefined };
        try {
          persistState();
        } catch (error: unknown) {
          state = pendingState;
          try {
            if (pi.getThinkingLevel() !== previousThinkingLevel) {
              pi.setThinkingLevel(previousThinkingLevel);
            }
          } catch {}
          try {
            persistState();
          } catch {}
          notifyCurrent(
            `Unable to apply fresh implementation settings because their one-shot state could not be consumed: ${safeTerminalText(error instanceof Error ? error.message : String(error))}. The implementation request was not sent; retry after session persistence is available.`,
          );
          return "blocked";
        }
        if (application.holdForAdmission) pendingRuntimeAdmissionSession = session;
        return "ready";
      })
      .finally(() => {
        if (activeImplementationRuntimeApplication === application) {
          activeImplementationRuntimeApplication = undefined;
        }
      });
    application = {
      sessionManager: session,
      completion,
      drainOnShutdown: false,
      holdForAdmission,
    };
    activeImplementationRuntimeApplication = application;
    return completion;
  }

  function applyPlanThinkingLevel() {
    if (state.manualThinkingLevel) {
      if (pi.getThinkingLevel() !== state.manualThinkingLevel) {
        pi.setThinkingLevel(state.manualThinkingLevel);
      }
      return;
    }
    const configured = configuredThinkingLevel(settings);
    if (!configured) {
      state = {
        ...state,
        previousThinkingLevel: undefined,
        appliedThinkingLevel: undefined,
      };
      return;
    }
    const current = pi.getThinkingLevel();
    if (!state.appliedThinkingLevel) state.previousThinkingLevel = current;
    if (current !== configured) pi.setThinkingLevel(configured);
    state.appliedThinkingLevel = pi.getThinkingLevel();
  }

  function captureManualThinkingLevel() {
    if (!state.appliedThinkingLevel) return;
    const current = pi.getThinkingLevel();
    if (current === state.appliedThinkingLevel) return;
    state = {
      ...state,
      manualThinkingLevel: current,
      previousThinkingLevel: undefined,
      appliedThinkingLevel: undefined,
    };
  }

  function restoreThinkingLevel() {
    captureManualThinkingLevel();
    const { appliedThinkingLevel, previousThinkingLevel } = state;
    if (appliedThinkingLevel && previousThinkingLevel && pi.getThinkingLevel() === appliedThinkingLevel) {
      pi.setThinkingLevel(previousThinkingLevel);
    }
    state = { ...state, appliedThinkingLevel: undefined, previousThinkingLevel: undefined };
  }

  function safeGetActiveTools() {
    try {
      return pi.getActiveTools();
    } catch {
      return DEFAULT_TOOLS;
    }
  }

  function installRestoredState(candidate: PlanModeState, ctx: ExtensionContext, firstPrompt = false) {
    const previousState = state;
    let installed = false;
    try {
      installed = tryInstallRestoredState(candidate, ctx);
      return installed;
    } finally {
      if (!installed && candidate.enabled && (candidate.startupPending || (firstPrompt && previousState.enabled))) {
        state = previousState;
        rollbackNewActivation({ enabled: false, awaitingAction: false, startupPending: true }, ctx);
      }
    }
  }

  function tryInstallRestoredState(candidate: PlanModeState, ctx: ExtensionContext) {
    const previousState = state;
    const previousWorkflowAllowedToolNames = workflowAllowedToolNames;
    const previousPendingWorkflowToolPolicy = pendingWorkflowToolPolicy;
    const previousOwner = workflowOwner;
    const wasEnabled = state.enabled;
    if (candidate.enabled && !workflowMutex.isOwner(workflowOwner)) {
      const owner = workflowMutex.acquire();
      if (!owner) {
        state = { enabled: false, awaitingAction: false };
        workflowAllowedToolNames = undefined;
        pendingWorkflowToolPolicy = undefined;
        reportRestoredWorkflowBusy(ctx);
        return false;
      }
      workflowOwner = owner;
    }

    try {
      if (candidate.enabled) {
        try {
          assertPlanModeHelperToolsAvailable(safeGetActiveTools());
        } catch {
          state = { enabled: false, awaitingAction: false };
          workflowAllowedToolNames = undefined;
          pendingWorkflowToolPolicy = undefined;
          if (workflowOwner !== previousOwner) {
            workflowMutex.release(workflowOwner);
            workflowOwner = previousOwner;
          }
          reportRestoredHelpersUnavailable(ctx);
          return false;
        }
      }
      if (wasEnabled && !candidate.enabled) {
        readyPresentationIntent = undefined;
        restoreThinkingLevel();
      }
      state = candidate;
      const policyChanged = state.enabled ? restoreWorkflowToolPolicy(state.workflowToolPolicy) : false;
      if (!state.enabled) {
        workflowAllowedToolNames = undefined;
        pendingWorkflowToolPolicy = undefined;
      }
      if (policyChanged) persistState();
      if (state.enabled) {
        applyPlanThinkingLevel();
        if (managedDraft(ctx) && state.draft) draft.bind(state.draft);
      } else if (wasEnabled) releaseWorkflowOwner();
      return true;
    } catch (error: unknown) {
      try {
        if (!wasEnabled && state.enabled) restoreThinkingLevel();
      } finally {
        state = previousState;
        workflowAllowedToolNames = previousWorkflowAllowedToolNames;
        pendingWorkflowToolPolicy = previousPendingWorkflowToolPolicy;
        if (workflowOwner !== previousOwner) {
          workflowMutex.release(workflowOwner);
          workflowOwner = previousOwner;
        }
      }
      throw error;
    }
  }

  function rollbackNewActivation(
    previousState: PlanModeState,
    ctx: ExtensionContext,
    previousOwner?: WorkflowMutexOwner,
  ) {
    const activatedOwner = workflowOwner;
    interaction.reset();
    readyPresentationIntent = undefined;
    try {
      if (state.enabled) {
        publishModeContract("normal", ctx);
        restoreThinkingLevel();
      }
    } finally {
      state = previousState;
      workflowAllowedToolNames = undefined;
      pendingWorkflowToolPolicy = undefined;
      try {
        persistState();
        updateUi(ctx);
      } finally {
        if (activatedOwner !== previousOwner) {
          workflowMutex.release(activatedOwner);
          workflowOwner = previousOwner;
        }
      }
    }
  }

  function bindWorkflowSessionIfNeeded(ctx: ExtensionContext) {
    if (currentSession === ctx.sessionManager) return;
    planPane.reset();
    widgetStates = createWidgetStates();
    currentSession = ctx.sessionManager;
    workflowOwner = undefined;
    workflowMutex.bindSession(ctx.sessionManager);
  }

  function releaseWorkflowOwner() {
    const owner = workflowOwner;
    workflowMutex.release(owner);
    if (!workflowMutex.isOwner(owner)) workflowOwner = undefined;
  }

  function reportWorkflowBusy(ctx: ExtensionContext) {
    const message = "Another workflow is active in this session. End it before starting Plan mode.";
    if (!ctx.hasUI) throw new Error(message);
    ctx.ui.notify(message, "warning");
    return false;
  }

  function reportRestoredWorkflowBusy(ctx: ExtensionContext) {
    if (!ctx.hasUI) return;
    ctx.ui.notify(
      "Plan mode was not restored because another workflow is active in this session. Reload or start Plan mode after it ends.",
      "warning",
    );
  }

  function reportRestoredHelpersUnavailable(ctx: ExtensionContext) {
    if (!ctx.hasUI) return;
    ctx.ui.notify(
      "Plan mode was not restored because its helper tools are unavailable under the active tool policy.",
      "warning",
    );
  }

  function reportHelperActivationFailure(ctx: ExtensionContext, error: unknown) {
    const detail = safeTerminalText(error instanceof Error ? error.message : String(error));
    const message = `Cannot start Plan mode: ${detail}.`;
    if (!ctx.hasUI) throw new Error(message, { cause: error });
    ctx.ui.notify(message, "error");
    return false;
  }

  function createWidgetStates() {
    return { planning: { collapsed: true }, stored: { collapsed: false } };
  }

  function currentWidgetState() {
    return state.enabled ? widgetStates.planning : widgetStates.stored;
  }

  function canEditDraft(ctx: ExtensionContext) {
    if (ctx.mode !== "tui" || state.startupPending || state.awaitingAction) return false;
    if (!draft.path() || !captureDraftOwner(ctx)()) return false;
    const active = new Set(safeGetActiveTools());
    const tools = safeGetAllTools();
    return ["write", "edit"].some((name) =>
      isActiveNativeDraftTool(
        tools.find((tool) => tool.name === name),
        active,
      ),
    );
  }

  function updateUi(ctx: ExtensionContext) {
    updatePlanModeUi(ctx, state, {
      toolNames: planModePolicyToolNames,
      toolSummary: formatToolSummary,
      interactionShortcut: interaction.shortcutKey(ctx),
      widgetState: currentWidgetState(),
      managedDraft: canEditDraft(ctx),
    });
    updatePlanPane(ctx);
  }

  function updatePlanPane(ctx: ExtensionContext) {
    if (shutdownStarted || currentSession !== ctx.sessionManager) return;
    const content = state.latestPlan ?? (managedDraft(ctx) ? draft.preview() : undefined);
    planPane.update(
      ctx,
      state.enabled ? configuredPlanPane(settings) : "off",
      content,
      paneWidthSaves.pending?.ratio ?? configuredPlanPaneWidthRatio(settings),
      (ratio) => void savePlanPaneWidth(ctx, ratio),
    );
  }

  async function savePlanPaneWidth(ctx: ExtensionContext, ratio: number) {
    if (
      shutdownStarted ||
      currentSession !== ctx.sessionManager ||
      !state.enabled ||
      !workflowMutex.isOwner(workflowOwner)
    ) {
      return;
    }
    const saves = paneWidthSaves;
    const lifecycle = captureMenuLifecycle();
    const request = { ratio };
    saves.pending = request;
    updatePlanPane(ctx);
    const updateSettings = dependencies.updateSettings ?? updatePlanModeSettings;
    try {
      await updateSettings(
        { planPaneWidthRatio: ratio },
        explicitPlanModeSettingsPath ? { settingsPath: explicitPlanModeSettingsPath } : undefined,
      );
      if (paneWidthSaves !== saves || shutdownStarted) return;
      settingsReadRevision += 1;
      settings = { ...settings, planPaneWidthRatio: ratio };
      if (settingsWatch) schedulePlanModeSettingsReload(menuGeneration);
    } catch (error) {
      if (paneWidthSaves !== saves || shutdownStarted || saves.pending !== request) return;
      if (lifecycle.isCurrent())
        ctx.ui.notify(`Unable to save Plan pane width: ${terminalErrorDetail(error)}.`, "warning");
    }
    if (saves.pending !== request) return;
    delete saves.pending;
    if (currentSessionContext) updatePlanPane(currentSessionContext);
  }

  async function saveLastInteractionMode(mode: PlanInteractionMode, ctx: ExtensionContext) {
    if (!configuredRememberInteractionMode(settings)) return;
    const saves = interactionModeSaves;
    const request = { mode };
    saves.pending = request;
    try {
      await (dependencies.updateSettings ?? updatePlanModeSettings)(
        { lastInteractionMode: mode },
        { settingsPath: explicitPlanModeSettingsPath },
      );
      if (interactionModeSaves !== saves || shutdownStarted) return;
      settingsReadRevision += 1;
      settings = { ...settings, lastInteractionMode: mode };
      if (settingsWatch) schedulePlanModeSettingsReload(menuGeneration);
    } catch (error) {
      if (interactionModeSaves === saves && !shutdownStarted && saves.pending === request && ctx.hasUI) {
        ctx.ui.notify(`Unable to remember Plan interaction mode: ${terminalErrorDetail(error)}.`, "warning");
      }
    } finally {
      if (saves.pending === request) delete saves.pending;
    }
  }

  function clearUi(ctx: ExtensionContext) {
    clearPlanModeUi(ctx);
  }

  function planStatusText() {
    return formatPlanModeStatusText(
      state,
      formatToolSummary,
      state.enabled && state.draft?.status === "active" && draft.path() !== undefined,
    );
  }

  function implementationOutcome() {
    return implementationRetentionPreview(configuredImplementationPlanRetention(settings));
  }

  function formatToolSummary() {
    const names = planModePolicyToolNames();
    return `Plan policy allows: ${names.length > 0 ? names.join(", ") : "none"}. Model-visible tools stay unchanged.`;
  }

  function toolByName(toolName: string) {
    return safeGetAllTools().find((candidate) => candidate.name === toolName);
  }

  function terminalToolName(value: string) {
    const safe = safeTerminalText(value) || "(unnamed tool)";
    return safe.length > 120 ? `${safe.slice(0, 119)}…` : safe;
  }

  function terminalModelReference(model: { provider: string; modelId: string }) {
    const safe = safeTerminalText(`${model.provider}/${model.modelId}`) || "(unnamed model)";
    return safe.length > 160 ? `${safe.slice(0, 159)}…` : safe;
  }

  function terminalErrorDetail(error: unknown) {
    const safe = safeTerminalText(error instanceof Error ? error.message : String(error));
    if (!safe) return "unknown error";
    return safe.length > 500 ? `${safe.slice(0, 499)}…` : safe;
  }

  function safeTerminalText(value: string) {
    return [...stripVTControlCharacters(value)]
      .map((character) => {
        const codePoint = character.codePointAt(0) ?? 0;
        return codePoint <= 0x1f ||
          (codePoint >= 0x7f && codePoint <= 0x9f) ||
          (codePoint >= 0x202a && codePoint <= 0x202e) ||
          (codePoint >= 0x2066 && codePoint <= 0x2069)
          ? " "
          : character;
      })
      .join("")
      .trim();
  }
}

export { completePlanArguments } from "./command.js";
export {
  extractProposedPlan,
  latestAssistantText,
  parseProposedPlan,
  stripProposedPlanBlocks,
  stripProposedPlanBlocksFromMessage,
} from "./message-transform.js";
export { createModeContractMessage, modeContractContent } from "./mode-contract.js";
export { buildPlanModePrompt } from "./prompt.js";
export { normalizePlanModeQuestionParams } from "./question-tool.js";
export { withRequiredPlanModeTools } from "./required-tools.js";
export { normalizePlanModeSettings, readPlanModeSettings } from "./settings.js";
export { canSelectToolInPlanMode, classifyPlanModeTool, isSafeCommand } from "./tool-policy.js";
