import {
  type Api,
  type AssistantMessage,
  clampThinkingLevel,
  getSupportedThinkingLevels,
  type Model,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { MenuContext, RunMenuResult } from "@narumitw/pi-tui-kit";
import type {
  BtwBringToMainSegment,
  BtwBringToMainSummary,
  BtwTextRangeSelector,
  BtwTextRangeSelectorState,
} from "./bring-to-main.js";
import type { BtwDisplayModel } from "./conversation-chrome.js";
import type { RunBtwFloating } from "./floating-ui.js";
import type { RunBtwFullscreen } from "./fullscreen-ui.js";
import type { importMainUpdates } from "./import-main-updates.js";
import { buildMainContextSnapshot, captureMainContextSource } from "./main-context-snapshot.js";
import { registerBtwMainThreadUpdates } from "./main-thread-updates.js";
import type { pickMainEntry } from "./main-tree-picker.js";
import type { BtwCommandMenuResult, BtwResumeThreadSummary } from "./menu.js";
import { type BtwSessionLifetime, registerBtwSessionLifetimes } from "./session-lifetime.js";
import {
  BTW_LAYOUTS,
  type BtwSettings,
  effectiveBtwLayout,
  effectiveBtwSidePaneRatio,
  effectiveFullscreenCopyOnSelect,
  effectiveRememberThinkingLevelChanges,
  parseBtwModelReference,
  readBtwSettings,
  updateBtwSettings,
} from "./settings.js";
import {
  BTW_THINKING_LEVELS,
  type BtwThinkingLevel,
  type CompleteSimpleFunction,
  completeSideThreadTurn,
  createSideThread,
  type SideQuestionAuth,
  type SideThread,
  sideTranscript,
} from "./side-thread.js";
import { sanitizeSingleLine } from "./text.js";
import { type BtwMarkdownTransformers, prepareBtwTranscriptMarkdown } from "./transcript-markdown.js";
import type { BtwThinkingControl, TranscriptPagerAction } from "./transcript-pager.js";

export { buildConversationContext } from "./conversation-context.js";
export {
  BTW_LAYOUTS,
  BTW_SETTINGS_FILE,
  type BtwLayout,
  type BtwSettings,
  type BtwSettingsLoadResult,
  normalizeBtwSettings,
  parseBtwModelReference,
  readBtwSettings,
} from "./settings.js";
export {
  BTW_THINKING_LEVELS,
  type BtwThinkingLevel,
  buildUserPrompt,
  completeSideQuestion,
} from "./side-thread.js";
export { sanitizeSingleLine } from "./text.js";

interface LoadBtwThinkingLevelOptions {
  settingsPath?: string;
  warn?: (message: string) => void;
}

type BtwModelRegistry = Pick<ExtensionCommandContext["modelRegistry"], "find" | "getAvailable">;

type BtwCompletionRegistry = Pick<ExtensionCommandContext["modelRegistry"], "streamSimple">;

export function createModelRegistryCompleteSimple(
  modelRegistry: BtwCompletionRegistry,
  onPartial?: (message: AssistantMessage) => void,
): CompleteSimpleFunction {
  const completeSimple: CompleteSimpleFunction = async (model, context, options) => {
    const stream = modelRegistry.streamSimple(model, context, options);
    if (onPartial) {
      for await (const event of stream) {
        if (event.type === "text_delta" || event.type === "text_end") onPartial(event.partial);
      }
    }
    return stream.result();
  };
  completeSimple.appliesRequestHeaderTransforms = true;
  return completeSimple;
}

interface ResolveBtwModelOptions {
  settings: BtwSettings;
  currentModel: Model<Api> | undefined;
  modelRegistry: BtwModelRegistry;
  warn?: (message: string) => void;
}

export interface ResolvedBtwModel {
  model: Model<Api>;
  /** @deprecated Pi resolves request authentication through modelRegistry.streamSimple(). */
  auth?: SideQuestionAuth;
}

export interface BtwThreadState {
  id: string;
  title?: string;
  thread: SideThread;
  thinkingLevel: BtwThinkingLevel;
  createdAt: number;
  updatedAt: number;
}

export async function resolveBtwModel({
  settings,
  currentModel,
  modelRegistry,
  warn,
}: ResolveBtwModelOptions): Promise<ResolvedBtwModel | undefined> {
  const reportWarning = (message: string) => warn?.(sanitizeSingleLine(message));
  const availableModels = modelRegistry.getAvailable();
  const isAvailable = (model: Model<Api>): boolean =>
    availableModels.some((candidate) => candidate.provider === model.provider && candidate.id === model.id);

  if (settings.model) {
    const fallback = currentModel ? `${currentModel.provider}/${currentModel.id}` : "the current model";
    const reference = parseBtwModelReference(settings.model);
    if (!reference) {
      reportWarning(`pi-btw model ${settings.model} is invalid; falling back to ${fallback}.`);
      return resolveBtwModel({ settings: {}, currentModel, modelRegistry, warn: reportWarning });
    }
    const configuredModel = modelRegistry.find(reference.provider, reference.modelId);
    if (!configuredModel) {
      reportWarning(`pi-btw model ${settings.model} was not found; falling back to ${fallback}.`);
    } else if (isAvailable(configuredModel)) {
      return { model: configuredModel };
    } else {
      const sameAsCurrent =
        configuredModel === currentModel ||
        (configuredModel.provider === currentModel?.provider && configuredModel.id === currentModel.id);
      const fallbackAction = sameAsCurrent ? "no distinct current model is available" : `falling back to ${fallback}`;
      reportWarning(`pi-btw model ${settings.model} is unavailable; ${fallbackAction}.`);
      if (sameAsCurrent) return undefined;
    }
  }

  return currentModel && isAvailable(currentModel) ? { model: currentModel } : undefined;
}

export async function loadBtwThinkingLevel(
  currentThinkingLevel: BtwThinkingLevel,
  options: LoadBtwThinkingLevelOptions = {},
): Promise<BtwThinkingLevel> {
  const settings = await readBtwSettings(options.settingsPath);
  if (settings.kind === "missing") return currentThinkingLevel;
  if (settings.kind === "loaded") {
    return settings.settings.thinkingLevel ?? currentThinkingLevel;
  }

  options.warn?.(
    sanitizeSingleLine(
      `pi-btw settings ignored: ${settings.reason}; expected optional model "provider/model-id", omitted thinkingLevel for Same as main thread or thinkingLevel "${BTW_THINKING_LEVELS.join('" | "')}", boolean rememberThinkingLevelChanges, boolean fullscreenCopyOnSelect, layout "${BTW_LAYOUTS.join('" | "')}", and sidePaneRatio from 0.2 to 0.8. Using current Pi thinking level.`,
    ),
  );
  return currentThinkingLevel;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readBtwSessionId(ctx: ExtensionCommandContext): string | undefined {
  const getSessionId = ctx.sessionManager.getSessionId;
  if (typeof getSessionId !== "function") return undefined;
  const sessionId = getSessionId.call(ctx.sessionManager);
  return sessionId.length > 0 ? sessionId : undefined;
}

function notifySafely(
  ctx: ExtensionCommandContext,
  message: string,
  level: Parameters<ExtensionCommandContext["ui"]["notify"]>[1],
): void {
  if (ctx.signal?.aborted) return;
  try {
    ctx.ui.notify(sanitizeSingleLine(message), level);
  } catch {}
}

export interface BtwExtensionDependencies {
  showCommandMenu?: (
    pi: ExtensionAPI,
    ctx: ExtensionCommandContext,
    resumeThreads: readonly BtwResumeThreadSummary[],
  ) => Promise<BtwCommandMenuResult>;
  pickMainEntry?: typeof pickMainEntry;
  loadSettings?: typeof loadSettingsForCommand;
  resolveModel?: typeof resolveBtwModelForCommand;
  runThread?: typeof runBtwThread;
  runFullscreen?: RunBtwFullscreen;
  runFloating?: RunBtwFloating;
}

const runFloatingOnFirstUse: RunBtwFloating = async (ctx, run, keybindings, onReady, initialPosition) => {
  const { runBtwFloating } = await import("./floating-ui.js");
  if (ctx.signal?.aborted) return;
  return runBtwFloating(ctx, run, keybindings, onReady, initialPosition);
};

const runFullscreenOnFirstUse: RunBtwFullscreen = async (ctx, run, options) => {
  const [{ runBtwFullscreen }] = await Promise.all([import("./fullscreen-ui.js"), import("./transcript-pager.js")]);
  if (ctx.signal?.aborted || options?.signal?.aborted || options?.canRestoreParent?.() === false) {
    throw new DOMException("Pi BTW session ended", "AbortError");
  }
  return runBtwFullscreen(ctx, run, options);
};

const pickEntryOnFirstUse: typeof pickMainEntry = async (pi, ctx) => {
  const { pickMainEntry } = await import("./main-tree-picker.js");
  if (ctx.signal?.aborted) return { kind: "closed" };
  return pickMainEntry(pi, ctx);
};

export default function btw(pi: ExtensionAPI, dependencies: BtwExtensionDependencies = {}) {
  const showCommandMenu = dependencies.showCommandMenu ?? showCommandMenuForBtw;
  const pickEntry = dependencies.pickMainEntry ?? pickEntryOnFirstUse;
  const loadSettings = dependencies.loadSettings ?? loadSettingsForCommand;
  const resolveModel = dependencies.resolveModel ?? resolveBtwModelForCommand;
  const runThread = dependencies.runThread ?? runBtwThread;
  const runFullscreen = dependencies.runFullscreen ?? runFullscreenOnFirstUse;
  const runFloating = dependencies.runFloating ?? runFloatingOnFirstUse;
  const subscribeMainThreadUpdates = registerBtwMainThreadUpdates(pi);
  const getLifetime = registerBtwSessionLifetimes(pi);
  const sessionThreads = new WeakMap<BtwSessionLifetime, Map<string, BtwThreadState>>();
  const activeCommands = new WeakSet<BtwSessionLifetime>();
  let nextThreadNumber = 1;
  const listResumeThreads = (resumableThreads: Map<string, BtwThreadState>): BtwResumeThreadSummary[] =>
    [...resumableThreads.values()]
      .reverse()
      .filter((state) => (state.thread.turns.length > 0 && state.title) || state.thread.updates.length > 0)
      .sort((first, second) => second.updatedAt - first.updatedAt || second.createdAt - first.createdAt)
      .map((state) => ({
        id: state.id,
        title: state.title ?? "Main context updates",
        questionCount: state.thread.turns.length,
      }));
  pi.registerCommand("btw", {
    description: "Ask a quick side question without adding it to the main conversation",
    handler: (args, ctx) => {
      const lifetime = getLifetime(ctx);
      if (lifetime.signal.aborted) return Promise.resolve();
      const commandCtx = Object.create(ctx) as ExtensionCommandContext;
      Object.defineProperty(commandCtx, "signal", { value: lifetime.signal, configurable: true });
      if (activeCommands.has(lifetime)) {
        notifySafely(commandCtx, "A /btw workspace is already open; close it before opening another.", "warning");
        return Promise.resolve();
      }
      activeCommands.add(lifetime);
      const ready = Promise.withResolvers<void>();
      let released = false;
      const task = lifetime.track(
        handleCommand(args, commandCtx, lifetime, () => {
          if (lifetime.signal.aborted) return;
          released = true;
          ready.resolve();
        })
          .catch((error: unknown) => {
            if (lifetime.signal.aborted) return;
            if (!released) throw error;
            notifySafely(commandCtx, `Pi BTW: ${formatError(error)}`, "error");
          })
          .finally(() => activeCommands.delete(lifetime)),
      );
      return Promise.race([task, ready.promise]);
    },
  });

  async function handleCommand(
    args: string,
    ctx: ExtensionCommandContext,
    lifetime: BtwSessionLifetime,
    releaseMainInput: () => void,
  ) {
    let resumableThreads = sessionThreads.get(lifetime);
    if (!resumableThreads) {
      resumableThreads = new Map();
      sessionThreads.set(lifetime, resumableThreads);
    }
    const question = args.trim();
    if (ctx.mode !== "tui") {
      ctx.ui.notify("/btw requires interactive TUI mode", "error");
      return;
    }

    let menuResult: BtwCommandMenuResult = "start";
    let selectedSource: ReturnType<typeof captureMainContextSource> | undefined;
    if (!question) {
      while (true) {
        menuResult = await showCommandMenu(pi, ctx, listResumeThreads(resumableThreads));
        if (lifetime.signal.aborted || menuResult === "closed") return;
        if (menuResult !== "tree") break;

        const treeResult = await pickEntry(pi, ctx);
        if (lifetime.signal.aborted || treeResult.kind === "closed") return;
        if (treeResult.kind === "back") continue;
        try {
          if (!ctx.sessionManager.getEntry(treeResult.entryId)) {
            notifySafely(ctx, "The selected main-thread entry is no longer available", "warning");
            continue;
          }
          const branch = ctx.sessionManager.getBranch(treeResult.entryId);
          if (branch.at(-1)?.id !== treeResult.entryId) {
            notifySafely(ctx, "The selected main-thread branch is no longer available", "warning");
            continue;
          }
          selectedSource = captureMainContextSource(ctx.sessionManager, treeResult.entryId, branch);
          menuResult = "start";
          break;
        } catch {
          return;
        }
      }
    }

    const settings = await loadSettings(ctx);
    if (lifetime.signal.aborted) return;
    const sameAsMainThinkingLevel = settings.thinkingLevel === undefined;
    const resolution = await resolveModel(settings, ctx);
    if (lifetime.signal.aborted) return;
    if (resolution.kind === "cancelled") {
      notifySafely(ctx, "Cancelled", "info");
      return;
    }
    if (resolution.kind === "unavailable") {
      notifySafely(ctx, "No available model for /btw", "error");
      return;
    }

    let state = typeof menuResult === "object" ? resumableThreads.get(menuResult.threadId) : undefined;
    if (typeof menuResult === "object" && !state) {
      notifySafely(ctx, "The selected /btw side thread is no longer available", "warning");
      return;
    }
    const startingTurnCount = state?.thread.turns.length ?? 0;
    let initialMarkdown: BtwMarkdownTransformers | undefined;

    const openThread = (workspaceCtx: ExtensionCommandContext) => {
      if (workspaceCtx.signal?.aborted) return Promise.resolve({ kind: "closed" as const });
      if (!state) {
        const createdAt = Date.now();
        const source = selectedSource ?? captureMainContextSource(workspaceCtx.sessionManager);
        state = {
          id: `btw-${nextThreadNumber}`,
          thread: createSideThread(source.conversationContext, source.anchor),
          thinkingLevel: settings.thinkingLevel ?? pi.getThinkingLevel(),
          createdAt,
          updatedAt: createdAt,
        };
        nextThreadNumber += 1;
      }
      return lifetime.track(
        runThread({
          initialQuestion: question || undefined,
          initialMarkdown: state.thread.turns.length === startingTurnCount ? initialMarkdown : undefined,
          selected: resolution.selected,
          thinkingLevel: state.thinkingLevel,
          rememberThinkingLevelChanges: !sameAsMainThinkingLevel && effectiveRememberThinkingLevelChanges(settings),
          state,
          ctx: workspaceCtx,
        }),
      );
    };
    try {
      const layout = effectiveBtwLayout(settings);
      if (layout === "floating") {
        const saved = settings.floatingWindowPosition;
        const position = await runFloating(ctx, openThread, settings.keybindings, releaseMainInput, saved);
        if (position && !lifetime.signal.aborted && (position.col !== saved?.col || position.row !== saved?.row)) {
          try {
            await updateBtwSettings({ floatingWindowPosition: position }, { signal: lifetime.signal });
          } catch (error) {
            notifySafely(
              ctx,
              `Pi BTW: could not remember the floating window position: ${formatError(error)}`,
              "warning",
            );
          }
        }
      } else {
        if (state || question) {
          initialMarkdown = await prepareBtwTranscriptMarkdown(
            state ? sideTranscript(state.thread) : [],
            question,
            lifetime.signal,
          );
          if (!initialMarkdown || lifetime.signal.aborted) return;
        }
        await runFullscreen(ctx, openThread, {
          signal: lifetime.signal,
          canRestoreParent: lifetime.canRestoreParent,
          copyOnSelect: effectiveFullscreenCopyOnSelect(settings),
          layout,
          ...(layout !== "fullscreen" ? { onSplitReady: releaseMainInput } : {}),
          sidePaneRatio: effectiveBtwSidePaneRatio(settings),
          persistSidePaneRatio: (ratio, signal) =>
            updateBtwSettings({ sidePaneRatio: ratio }, { signal }).then(() => undefined),
          subscribeMainThreadUpdates: (listener) => subscribeMainThreadUpdates(ctx.sessionManager, listener),
          ...(settings.keybindings ? { keybindings: settings.keybindings } : {}),
        });
      }
    } finally {
      if (
        !lifetime.signal.aborted &&
        state &&
        ((state.title && state.thread.turns.length > 0) || state.thread.updates.length > 0)
      ) {
        if (state.thread.turns.length > startingTurnCount) {
          resumableThreads.delete(state.id);
        }
        resumableThreads.set(state.id, state);
      }
    }
  }
}

async function showCommandMenuForBtw(
  pi: ExtensionAPI,
  ctx: ExtensionCommandContext,
  resumeThreads: readonly BtwResumeThreadSummary[],
): Promise<BtwCommandMenuResult> {
  const { showBtwCommandMenu } = await import("./menu.js");
  if (ctx.signal?.aborted) return "closed";
  return showBtwCommandMenu(ctx, {
    currentThinkingLevel: pi.getThinkingLevel(),
    resumeThreads,
  });
}

async function loadSettingsForCommand(ctx: ExtensionCommandContext): Promise<BtwSettings> {
  const settingsResult = await readBtwSettings();
  if (settingsResult.kind === "loaded") return settingsResult.settings;
  if (settingsResult.kind === "invalid") {
    notifySafely(ctx, `pi-btw settings ignored: ${settingsResult.reason}`, "warning");
  }
  return {};
}

type ModelResolutionOutcome =
  { kind: "cancelled" } | { kind: "unavailable" } | { kind: "selected"; selected: ResolvedBtwModel };

async function resolveBtwModelForCommand(
  settings: BtwSettings,
  ctx: ExtensionCommandContext,
): Promise<ModelResolutionOutcome> {
  const selected = await resolveBtwModel({
    settings,
    currentModel: ctx.model,
    modelRegistry: ctx.modelRegistry,
    warn: (message) => notifySafely(ctx, message, "warning"),
  });
  return selected ? { kind: "selected", selected } : { kind: "unavailable" };
}

interface RunBtwThreadDependencies {
  ask?: typeof askThreadQuestion;
  interact?: typeof showThreadComposer;
  chooseBringToMain?: typeof chooseBringToMain;
  deliverBringToMain?: typeof loadBringToMainDraft;
  persistThinkingLevel?: (level: BtwThinkingLevel) => Promise<unknown>;
  now?: () => number;
  importUpdates?: typeof importMainUpdates;
}

export type BtwThreadResult = { kind: "closed" };

type BtwThreadThinkingControl = Omit<BtwThinkingControl, "keybindings">;

interface BtwThreadSteeringControl {
  questions: readonly string[];
  submit: (question: string) => void;
  thinking: BtwThreadThinkingControl;
}

type BtwBringToMainChoice =
  | BtwThreadResult
  | {
      kind: "bringToMain";
      draft: string;
      summary: BtwBringToMainSummary;
      selectionState?: BtwTextRangeSelectorState;
    }
  | { kind: "back" };

type BtwBringToMainDelivery = "loaded" | "back" | "closed";

interface RunBtwThreadOptions {
  initialQuestion?: string;
  initialMarkdown?: BtwMarkdownTransformers;
  selected: ResolvedBtwModel;
  thinkingLevel: BtwThinkingLevel;
  rememberThinkingLevelChanges?: boolean;
  settingsPath?: string;
  state?: BtwThreadState;
  ctx: ExtensionCommandContext;
  dependencies?: RunBtwThreadDependencies;
}

export async function runBtwThread({
  initialQuestion,
  initialMarkdown,
  selected,
  thinkingLevel,
  rememberThinkingLevelChanges = false,
  settingsPath,
  state,
  ctx,
  dependencies = {},
}: RunBtwThreadOptions): Promise<BtwThreadResult> {
  if (ctx.signal?.aborted) return { kind: "closed" };
  const ask = dependencies.ask ?? askThreadQuestion;
  const interact = dependencies.interact ?? showThreadComposer;
  const chooseBringToMainAction = dependencies.chooseBringToMain ?? chooseBringToMain;
  const deliverBringToMainDraft = dependencies.deliverBringToMain ?? loadBringToMainDraft;
  const persistThinkingLevel =
    dependencies.persistThinkingLevel ??
    ((level: BtwThinkingLevel) => updateBtwSettings({ thinkingLevel: level }, { settingsPath }));
  const now = dependencies.now ?? Date.now;
  const source = state ? undefined : captureMainContextSource(ctx.sessionManager);
  const thread = state?.thread ?? createSideThread(source?.conversationContext ?? "", source?.anchor);
  const thinkingLevels = getSupportedThinkingLevels(selected.model);
  const pendingWrites = new Set<Promise<void>>();
  const steeringQuestions: string[] = [];
  let activeThinkingLevel = clampThinkingLevel(selected.model, state?.thinkingLevel ?? thinkingLevel);
  if (state) state.thinkingLevel = activeThinkingLevel;
  let pendingQuestion = initialQuestion;
  let composerDraft: string | undefined;
  const createThinkingControl = (): BtwThreadThinkingControl => ({
    level: activeThinkingLevel,
    levels: thinkingLevels,
    onChange: (level) => {
      if (ctx.signal?.aborted || !thinkingLevels.includes(level)) return;
      activeThinkingLevel = level;
      if (state) state.thinkingLevel = level;
      if (!rememberThinkingLevelChanges) return;
      let write!: Promise<void>;
      write = Promise.resolve()
        .then(() => persistThinkingLevel(level))
        .then(() => undefined)
        .catch((error: unknown) => {
          notifySafely(
            ctx,
            `Thinking level changed to ${level}, but could not be remembered in pi-btw.json: ${formatError(error)}`,
            "warning",
          );
        })
        .finally(() => pendingWrites.delete(write));
      pendingWrites.add(write);
    },
  });

  try {
    while (true) {
      if (ctx.signal?.aborted) return { kind: "closed" };
      if (!pendingQuestion) {
        const action = await interact(
          thread,
          thread.turns.length > 0,
          ctx,
          composerDraft,
          createThinkingControl(),
          { id: selected.model.id, provider: selected.model.provider },
          initialMarkdown,
        );
        initialMarkdown = undefined;
        if (ctx.signal?.aborted || action.kind === "close") return { kind: "closed" };
        if (action.kind === "importMainUpdates") {
          composerDraft = action.questionDraft;
          const importUpdates =
            dependencies.importUpdates ?? (await import("./import-main-updates.js")).importMainUpdates;
          if (ctx.signal?.aborted) return { kind: "closed" };
          const result = await importUpdates(thread, ctx);
          if (ctx.signal?.aborted || result === "close") return { kind: "closed" };
          continue;
        }
        if (action.kind === "bringToMain") {
          const choice = await chooseBringToMainAction(thread, ctx);
          if (ctx.signal?.aborted) return { kind: "closed" };
          if (choice.kind === "closed") return choice;
          if (choice.kind === "back") {
            composerDraft = action.questionDraft;
            continue;
          }
          const delivery = await deliverBringToMainDraft(choice.draft, ctx, choice.summary);
          if (ctx.signal?.aborted || delivery === "loaded" || delivery === "closed") return { kind: "closed" };
          composerDraft = action.questionDraft;
          continue;
        }
        composerDraft = undefined;
        pendingQuestion = action.question;
      }

      const result = await ask(
        thread,
        pendingQuestion,
        selected,
        activeThinkingLevel,
        ctx,
        {
          questions: steeringQuestions,
          submit: (question) => {
            if (!ctx.signal?.aborted) steeringQuestions.push(question);
          },
          thinking: createThinkingControl(),
        },
        initialMarkdown,
      );
      initialMarkdown = undefined;
      if (ctx.signal?.aborted) return { kind: "closed" };
      if (result.kind === "aborted") {
        notifySafely(ctx, "Cancelled", "info");
        return { kind: "closed" };
      }
      if (result.kind === "error") {
        thread.turns.push({
          kind: "error",
          question: pendingQuestion,
          answer: result.message,
        });
      }
      if (state) {
        state.title ||= sanitizeSingleLine(pendingQuestion) || "Untitled side thread";
        state.updatedAt = now();
      }

      pendingQuestion = steeringQuestions.shift();
    }
  } finally {
    await Promise.allSettled([...pendingWrites]);
  }
}

interface ChooseBringToMainDependencies {
  showMenu?: typeof showBtwMenu;
  showPreview?: typeof showBringToMainPreview;
}

export async function chooseBringToMain(
  thread: SideThread,
  ctx: ExtensionCommandContext,
  dependencies: ChooseBringToMainDependencies = {},
): Promise<BtwBringToMainChoice> {
  if (ctx.signal?.aborted) return { kind: "closed" };
  const [
    {
      getAnsweredTurns,
      buildQuickBringToMainSegments,
      estimateBringToMainTokens,
      formatBtwBringToMain,
      summarizeBringToMain,
      BtwTextRangeSelector,
    },
    { showBtwCustomPreservingEditor },
  ] = await Promise.all([import("./bring-to-main.js"), import("./menu.js")]);
  if (ctx.signal?.aborted) return { kind: "closed" };
  const answered = getAnsweredTurns(thread.turns);
  if (answered.length === 0) return { kind: "back" };
  const showMenu = dependencies.showMenu ?? showBtwMenu;
  const showPreview = dependencies.showPreview ?? showBringToMainPreview;
  const makeChoice = (segments: readonly BtwBringToMainSegment[]) => ({
    kind: "bringToMain" as const,
    draft: formatBtwBringToMain(segments),
    summary: summarizeBringToMain(segments),
  });

  const latestSegments = buildQuickBringToMainSegments(thread.turns, { kind: "latest" });
  const entireSegments = buildQuickBringToMainSegments(thread.turns, { kind: "entire" });
  const latestOption = `Latest question and answer  1 Q&A · ~${estimateBringToMainTokens(latestSegments)} tokens`;
  const fromOption = "From a question onward…  Choose a starting question";
  const exactOption = "Select exact text…  Lines or characters";
  const entireOption = `Entire side thread  ${answered.length} Q&A · ~${estimateBringToMainTokens(entireSegments)} tokens`;
  const cancelOption = "Cancel  Return to the side thread";
  let selectedScope: string | undefined;

  while (true) {
    const scopeResult = await showMenu(
      ctx,
      "Bring what back to the main thread?",
      [latestOption, fromOption, exactOption, entireOption, cancelOption],
      selectedScope,
    );
    if (ctx.signal?.aborted || scopeResult.kind === "close") return { kind: "closed" };
    if (scopeResult.kind === "back" || scopeResult.value === cancelOption) return { kind: "back" };
    const scope = scopeResult.value;
    selectedScope = scope;
    if (scope === latestOption) return makeChoice(latestSegments);
    if (scope === entireOption) {
      const choice = makeChoice(entireSegments);
      const preview = await showPreview(ctx, choice.draft, choice.summary);
      if (ctx.signal?.aborted || preview.kind === "close") return { kind: "closed" };
      if (preview.kind === "back") continue;
      return choice;
    }
    if (scope === fromOption) {
      const questions = answered.map(
        (turn, index) => `${index + 1}. ${truncatePreview(sanitizeSingleLine(turn.question))}`,
      );
      let selectedQuestion: string | undefined;
      while (true) {
        const questionResult = await showMenu(ctx, "Start from which question?", questions, selectedQuestion);
        if (ctx.signal?.aborted || questionResult.kind === "close") return { kind: "closed" };
        if (questionResult.kind === "back") break;
        const answeredTurnIndex = questions.indexOf(questionResult.value);
        if (answeredTurnIndex < 0) continue;
        selectedQuestion = questionResult.value;
        const choice = makeChoice(buildQuickBringToMainSegments(thread.turns, { kind: "from", answeredTurnIndex }));
        const preview = await showPreview(ctx, choice.draft, choice.summary);
        if (ctx.signal?.aborted || preview.kind === "close") return { kind: "closed" };
        if (preview.kind === "back") continue;
        return choice;
      }
      continue;
    }

    if (scope !== exactOption) continue;
    let selectionState: BtwTextRangeSelectorState | undefined;
    while (true) {
      const selectedRange = await showBtwCustomPreservingEditor<BtwBringToMainChoice>(
        ctx,
        (tui, theme, keybindings, done) => {
          let selector: BtwTextRangeSelector;
          selector = new BtwTextRangeSelector(
            tui,
            theme,
            keybindings,
            thread.turns,
            (action) => {
              if (action.kind === "back") done({ kind: "back" });
              else if (action.kind === "close") done({ kind: "closed" });
              else done({ ...makeChoice(action.segments), selectionState: selector.getState() });
            },
            selectionState,
          );
          return selector;
        },
      );
      if (ctx.signal?.aborted || !selectedRange) return { kind: "closed" };
      if (selectedRange.kind === "closed") return selectedRange;
      if (selectedRange.kind === "back") break;
      const preview = await showPreview(ctx, selectedRange.draft, selectedRange.summary);
      if (ctx.signal?.aborted || preview.kind === "close") return { kind: "closed" };
      if (preview.kind === "back") {
        selectionState = selectedRange.selectionState;
        continue;
      }
      return {
        kind: "bringToMain",
        draft: selectedRange.draft,
        summary: selectedRange.summary,
      };
    }
  }
}

type BtwMenuSelectorAction = { kind: "select"; value: string } | { kind: "back" } | { kind: "close" };

type BtwBringToMainPreviewAction = { kind: "bring" } | { kind: "back" } | { kind: "close" };

async function showBringToMainPreview(
  ctx: ExtensionCommandContext,
  draft: string,
  summary: BtwBringToMainSummary,
): Promise<BtwBringToMainPreviewAction> {
  const [{ defineMenu, runMenu }, { runBtwMenuPreservingEditor }] = await Promise.all([
    import("@narumitw/pi-tui-kit"),
    import("./menu.js"),
  ]);
  if (ctx.signal?.aborted) return { kind: "close" };
  let confirmed = false;
  const count = summary.messages === 1 ? "1 message" : `${summary.messages} messages`;
  const lineCount = summary.lines === 1 ? "1 line" : `${summary.lines} lines`;
  const menu = defineMenu<void, "preview", "bring", MenuContext>({
    start: "preview",
    screens: {
      preview: () => ({
        kind: "review",
        title: `Preview · ${count} · ${lineCount} · ~${summary.tokens} tokens`,
        content: draft,
        viewportSize: "adaptive",
        hint: "back",
        confirm: { id: "bring", label: "Bring", action: "bring" },
      }),
    },
    actions: {
      bring: async () => {
        confirmed = true;
        return { kind: "close" } as const;
      },
    },
  });
  const result = await runBtwMenuPreservingEditor(ctx, (menuContext) =>
    runMenu(menuContext, menu, { getState: () => undefined, signal: ctx.signal }),
  );
  if (ctx.signal?.aborted) return { kind: "close" };
  if (confirmed && result.kind === "closed" && result.reason === "close") {
    return { kind: "bring" };
  }
  return terminalBtwMenuAction(result);
}

async function showBtwMenu(
  ctx: ExtensionCommandContext,
  title: string,
  options: readonly string[],
  initialValue?: string,
): Promise<BtwMenuSelectorAction> {
  const [{ defineMenu, runMenu }, { runBtwMenuPreservingEditor }] = await Promise.all([
    import("@narumitw/pi-tui-kit"),
    import("./menu.js"),
  ]);
  if (ctx.signal?.aborted) return { kind: "close" };
  const items = options.map((label, index) => ({ id: `option-${index}`, label }));
  const initialIndex = initialValue === undefined ? -1 : options.indexOf(initialValue);
  let selectedValue: string | undefined;
  const menu = defineMenu<void, "choices", "select", MenuContext>({
    start: "choices",
    screens: {
      choices: () => ({
        kind: "choice",
        title,
        items,
        action: "select",
        initialItemId: initialIndex >= 0 ? `option-${initialIndex}` : undefined,
        hint: "back",
      }),
    },
    actions: {
      select: async ({ itemId }: { itemId: string }) => {
        const index = Number.parseInt(itemId.slice("option-".length), 10);
        selectedValue = options[index];
        return selectedValue === undefined ? ({ kind: "stay" } as const) : ({ kind: "close" } as const);
      },
    },
  });
  const result = await runBtwMenuPreservingEditor(ctx, (menuContext) =>
    runMenu(menuContext, menu, { getState: () => undefined, signal: ctx.signal }),
  );
  if (ctx.signal?.aborted) return { kind: "close" };
  return selectedValue !== undefined && result.kind === "closed" && result.reason === "close"
    ? { kind: "select", value: selectedValue }
    : terminalBtwMenuAction(result);
}

function terminalBtwMenuAction(result: RunMenuResult): { kind: "back" } | { kind: "close" } {
  if (result.kind === "closed") return { kind: result.reason };
  if (result.kind === "error") throw result.error;
  return { kind: "close" };
}

export async function loadBringToMainDraft(
  draft: string,
  ctx: ExtensionCommandContext,
  summary: BtwBringToMainSummary,
): Promise<BtwBringToMainDelivery> {
  if (ctx.signal?.aborted) return "closed";
  const describeContent = () =>
    `${summary.messages} ${summary.messages === 1 ? "message" : "messages"} (~${summary.tokens} ${summary.tokens === 1 ? "token" : "tokens"})`;
  const existing = ctx.ui.getEditorText();
  if (!existing.trim()) {
    ctx.ui.setEditorText(draft);
    ctx.ui.notify(`Brought ${describeContent()} to the main editor. Review and submit when ready.`, "info");
    return "loaded";
  }

  const appendOption = "Append after current draft  Recommended";
  const replaceOption = "⚠ Replace current draft  Discards current editor text";
  const cancelOption = "Cancel  Return to the side thread";
  while (true) {
    const action = await showBtwMenu(ctx, "The main editor already has a draft", [
      appendOption,
      replaceOption,
      cancelOption,
    ]);
    if (ctx.signal?.aborted || action.kind === "close") return "closed";
    if (action.kind === "back" || action.value === cancelOption) return "back";
    if (action.value === appendOption) {
      ctx.ui.setEditorText(`${ctx.ui.getEditorText()}\n\n${draft}`);
      ctx.ui.notify(
        `Appended ${describeContent()} to the existing main-editor draft. Review and submit when ready.`,
        "info",
      );
      return "loaded";
    }
    if (action.value !== replaceOption) continue;

    const current = ctx.ui.getEditorText();
    const characters = [...current].length;
    const confirmed = await showBtwMenu(ctx, `Replace the current ${characters}-character editor draft?`, [
      "Back  Keep current editor text",
      "⚠ Replace current draft  Cannot be undone",
    ]);
    if (ctx.signal?.aborted || confirmed.kind === "close") return "closed";
    if (confirmed.kind === "back" || confirmed.value === "Back  Keep current editor text") continue;
    if (confirmed.value !== "⚠ Replace current draft  Cannot be undone") continue;
    if (ctx.ui.getEditorText() !== current) {
      ctx.ui.notify(
        "The main editor changed during confirmation. Review the updated draft and choose again.",
        "warning",
      );
      continue;
    }
    ctx.ui.setEditorText(draft);
    ctx.ui.notify(`Replaced the main-editor draft with ${describeContent()}. Review and submit when ready.`, "info");
    return "loaded";
  }
}

function truncatePreview(text: string): string {
  return text.length <= 72 ? text : `${text.slice(0, 69)}…`;
}

async function prepareCurrentTranscriptMarkdown(
  thread: SideThread,
  pendingQuestion: string | undefined,
  ctx: ExtensionCommandContext,
): Promise<BtwMarkdownTransformers | undefined> {
  while (true) {
    if (ctx.signal?.aborted) return undefined;
    const turnCount = thread.turns.length;
    const createMarkdownTransformers = ctx.signal
      ? await prepareBtwTranscriptMarkdown(sideTranscript(thread), pendingQuestion, ctx.signal)
      : await prepareBtwTranscriptMarkdown(sideTranscript(thread), pendingQuestion);
    if (!createMarkdownTransformers || ctx.signal?.aborted) return undefined;
    if (thread.turns.length === turnCount) return createMarkdownTransformers;
  }
}

async function askThreadQuestion(
  thread: SideThread,
  question: string,
  selected: ResolvedBtwModel,
  thinkingLevel: BtwThinkingLevel,
  ctx: ExtensionCommandContext,
  steering: BtwThreadSteeringControl,
  initialMarkdown?: BtwMarkdownTransformers,
) {
  const { BtwAnsweringView } = await import("./transcript-pager.js");
  if (ctx.signal?.aborted) return { kind: "aborted" as const };
  const createMarkdownTransformers = initialMarkdown ?? (await prepareCurrentTranscriptMarkdown(thread, question, ctx));
  if (!createMarkdownTransformers || ctx.signal?.aborted) return { kind: "aborted" as const };
  return ctx.ui.custom<Awaited<ReturnType<typeof completeSideThreadTurn>>>((tui, theme, keybindings, done) => {
    let settled = false;
    const view = new BtwAnsweringView(
      tui,
      theme,
      sideTranscript(thread),
      question,
      () => {
        if (settled) return;
        settled = true;
        done({ kind: "aborted" });
      },
      thinkingLevel,
      {
        model: { id: selected.model.id, provider: selected.model.provider },
        markdownTransformers: createMarkdownTransformers(theme),
        steering: {
          questions: steering.questions,
          onSubmit: steering.submit,
          thinking: { ...steering.thinking, keybindings },
        },
      },
    );
    completeSideThreadTurn({
      thread,
      question,
      model: selected.model,
      thinkingLevel,
      signal: view.signal,
      completeSimple: createModelRegistryCompleteSimple(ctx.modelRegistry, (partial) => view.showPartial(partial)),
      sessionId: readBtwSessionId(ctx),
    }).then((result) => {
      if (settled) return;
      settled = true;
      view.finish();
      done(result);
    });
    return view;
  });
}

async function showThreadComposer(
  thread: SideThread,
  startAtBottom: boolean,
  ctx: ExtensionCommandContext,
  initialQuestion: string | undefined,
  thinking: BtwThreadThinkingControl,
  model?: BtwDisplayModel,
  initialMarkdown?: BtwMarkdownTransformers,
): Promise<TranscriptPagerAction> {
  const { BtwTranscriptPager } = await import("./transcript-pager.js");
  if (ctx.signal?.aborted) return { kind: "close" };
  const createMarkdownTransformers =
    initialMarkdown ?? (await prepareCurrentTranscriptMarkdown(thread, initialQuestion, ctx));
  if (!createMarkdownTransformers || ctx.signal?.aborted) return { kind: "close" };
  let statusLeaf: string | null | undefined;
  let hasUpdates = false;
  const mainUpdates = () => {
    if (ctx.signal?.aborted || !thread.source) return false;
    const leaf = ctx.sessionManager.getLeafId();
    if (leaf !== statusLeaf) {
      statusLeaf = leaf;
      hasUpdates = buildMainContextSnapshot(ctx.sessionManager, thread.source).kind === "ready";
    }
    return hasUpdates;
  };
  return ctx.ui.custom<TranscriptPagerAction>(
    (tui, theme, keybindings, done) =>
      new BtwTranscriptPager(tui, theme, sideTranscript(thread), done, {
        mainUpdates,
        startAtBottom,
        initialQuestion,
        model,
        markdownTransformers: createMarkdownTransformers(theme),
        thinking: { ...thinking, keybindings },
      }),
  );
}
