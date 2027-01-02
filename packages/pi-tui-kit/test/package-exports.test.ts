import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { build } from "esbuild";
import { test } from "vitest";

const packageRoot = path.resolve("packages/pi-tui-kit");

test("passive widget entry keeps its eager graph limited to display helpers and Pi TUI", async () => {
  const result = await build({
    entryPoints: [path.join(packageRoot, "dist/editor-status-widget.js")],
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    write: false,
    metafile: true,
  });
  assert.deepEqual(
    Object.keys(result.metafile.inputs)
      .map((input) => path.basename(input))
      .sort(),
    ["editor-status-widget.js", "horizontal-rule.js", "terminal-text.js"],
  );
  const external = Object.values(result.metafile.outputs).flatMap((output) => output.imports);
  assert.ok(external.length > 0);
  assert.ok(external.every((entry) => entry.external && entry.path === "@earendil-works/pi-tui"));
});

test.for(["floating-frame", "floating-focus"])("%s entry loads only native Pi TUI", async (entry) => {
  const result = await build({
    entryPoints: [path.join(packageRoot, `dist/${entry}.js`)],
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    write: false,
    metafile: true,
  });
  assert.deepEqual(
    Object.keys(result.metafile.inputs).map((input) => path.basename(input)),
    [`${entry}.js`],
  );
  const imports = Object.values(result.metafile.outputs).flatMap((output) => output.imports);
  assert.ok(imports.length > 0);
  assert.ok(imports.every((entry) => entry.external && entry.path === "@earendil-works/pi-tui"));
});

test.for(["fullscreen-handoff", "fullscreen-layout", "input-guard"])("%s has no runtime imports", async (entry) => {
  const result = await build({
    entryPoints: [path.join(packageRoot, `dist/${entry}.js`)],
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    write: false,
    metafile: true,
  });
  assert.deepEqual(
    Object.keys(result.metafile.inputs).map((input) => path.basename(input)),
    [`${entry}.js`],
  );
  assert.deepEqual(
    Object.values(result.metafile.outputs).flatMap((output) => output.imports),
    [],
  );
});

test("key syntax entry has no eager runtime dependencies", async () => {
  const result = await build({
    stdin: {
      contents: 'export { canonicalizeConfiguredKey } from "@narumitw/pi-tui-kit/key-syntax";',
      resolveDir: packageRoot,
    },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    metafile: true,
  });
  assert.deepEqual(
    Object.keys(result.metafile.inputs)
      .map((input) => path.basename(input))
      .sort(),
    ["<stdin>", "key-matching.js"],
  );
  assert.deepEqual(
    Object.values(result.metafile.outputs).flatMap((output) => output.imports),
    [],
  );
});

test("key overlap entry uses only Pi TUI and key syntax", async () => {
  const result = await build({
    entryPoints: [path.join(packageRoot, "dist/key-overlap.js")],
    bundle: true,
    format: "esm",
    platform: "node",
    packages: "external",
    write: false,
    metafile: true,
  });
  assert.deepEqual(
    Object.keys(result.metafile.inputs)
      .map((input) => path.basename(input))
      .sort(),
    ["key-matching.js", "key-overlap.js"],
  );
  assert.deepEqual(
    Object.values(result.metafile.outputs)
      .flatMap((output) => output.imports)
      .map((entry) => entry.path),
    ["@earendil-works/pi-tui"],
  );
});

test("built package entrypoints resolve their documented exports", async (t) => {
  const productionSpecifier = "@narumitw/pi-tui-kit";
  const confirmationSpecifier = "@narumitw/pi-tui-kit/confirmation";
  const customInteractionSpecifier = "@narumitw/pi-tui-kit/custom-interaction";
  const documentReviewSpecifier = "@narumitw/pi-tui-kit/document-review";
  const editorStatusWidgetSpecifier = "@narumitw/pi-tui-kit/editor-status-widget";
  const floatingFocusSpecifier = "@narumitw/pi-tui-kit/floating-focus";
  const floatingFrameSpecifier = "@narumitw/pi-tui-kit/floating-frame";
  const fullscreenHandoffSpecifier = "@narumitw/pi-tui-kit/fullscreen-handoff";
  const fullscreenLayoutSpecifier = "@narumitw/pi-tui-kit/fullscreen-layout";
  const interactionHintsSpecifier = "@narumitw/pi-tui-kit/interaction-hints";
  const liveChoiceSpecifier = "@narumitw/pi-tui-kit/live-choice";
  const multiSelectSpecifier = "@narumitw/pi-tui-kit/multi-select";
  const questionnaireSpecifier = "@narumitw/pi-tui-kit/questionnaire";
  const selectorsSpecifier = "@narumitw/pi-tui-kit/selectors";
  const taskSpecifier = "@narumitw/pi-tui-kit/task";
  const terminalDocumentSpecifier = "@narumitw/pi-tui-kit/terminal-document";
  const terminalTextSpecifier = "@narumitw/pi-tui-kit/terminal-text";
  const testingSpecifier = "@narumitw/pi-tui-kit/testing";
  const production = await import(productionSpecifier);
  const confirmation = await import(confirmationSpecifier);
  const customInteraction = await import(customInteractionSpecifier);
  const documentReview = await import(documentReviewSpecifier);
  const editorStatusWidget = await import(editorStatusWidgetSpecifier);
  const floatingFocus = await import(floatingFocusSpecifier);
  const floatingFrame = await import(floatingFrameSpecifier);
  const fullscreenHandoff = await import(fullscreenHandoffSpecifier);
  const fullscreenLayout = await import(fullscreenLayoutSpecifier);
  const interactionHints = await import(interactionHintsSpecifier);
  const guardSpecifier = "@narumitw/pi-tui-kit/input-guard";
  const guard = await import(guardSpecifier);
  assert.deepEqual(Object.keys(guard), ["createPasteGuard"]);
  assert.equal(guard.createPasteGuard()("\x1b[200~"), "paste");
  const keySyntaxSpecifier = "@narumitw/pi-tui-kit/key-syntax";
  const keySyntax = await import(keySyntaxSpecifier);
  const keyOverlapSpecifier = "@narumitw/pi-tui-kit/key-overlap";
  const keyOverlap = await import(keyOverlapSpecifier);
  assert.deepEqual(Object.keys(keyOverlap), ["configuredKeysOverlap"]);
  assert.equal(keyOverlap.configuredKeysOverlap("CTRL+SHIFT+S", "Shift+Ctrl+S"), true);
  assert.equal(keyOverlap.configuredKeysOverlap("Ctrl+S", "Ctrl+Shift+S"), false);
  assert.equal(keyOverlap.configuredKeysOverlap("Ctrl+Shift+S", "Ctrl+]"), true);
  assert.equal(keyOverlap.configuredKeysOverlap("Ctrl+Shift+S", "Ctrl+]", { probeShiftedLetterSymbols: false }), false);
  assert.equal(keyOverlap.configuredKeysOverlap("bad key", "bad key"), false);
  const liveChoice = await import(liveChoiceSpecifier);
  const multiSelect = await import(multiSelectSpecifier);
  const questionnaire = await import(questionnaireSpecifier);
  const selectors = await import(selectorsSpecifier);
  const task = await import(taskSpecifier);
  const terminalDocument = await import(terminalDocumentSpecifier);
  const terminalText = await import(terminalTextSpecifier);
  const testing = await import(testingSpecifier);
  assert.equal(production.PI_EXTENSION_MENU_API_VERSION, 25);
  assert.equal(typeof production.runEditor, "function");
  assert.equal("EditorDialog" in production, false);
  assert.equal(typeof production.renderBoundedFrame, "function");
  assert.equal(typeof production.renderBoundedFrameLayout, "function");
  assert.equal(typeof production.createFramedSettingsMouseRouter, "function");
  assert.equal(typeof production.canonicalizeConfiguredKey, "function");
  assert.deepEqual(Object.keys(keySyntax), ["canonicalizeConfiguredKey"]);
  assert.equal(keySyntax.canonicalizeConfiguredKey, production.canonicalizeConfiguredKey);
  assert.equal(production.canonicalizeConfiguredKey("ALT+CTRL++"), "ctrl+alt++");
  assert.equal(production.canonicalizeConfiguredKey("PAGEUP"), "pageUp");
  assert.equal("configuredKeysOverlap" in production, false);
  assert.equal(typeof production.sanitizeTerminalDocument, "function");
  assert.equal(typeof production.hardWrapTerminalDocument, "function");
  assert.equal(typeof production.sanitizeTerminalText, "function");
  assert.equal(typeof production.formatInteractionHints, "function");
  assert.equal(typeof production.EditorStatusWidget, "function");
  assert.equal(typeof production.HorizontalRule, "function");
  assert.equal(typeof production.runConfirmation, "function");
  assert.equal(typeof production.runCustomInteraction, "function");
  assert.equal(production.FloatingFrame, floatingFrame.FloatingFrame);
  assert.equal(production.createFullscreenHandoff, fullscreenHandoff.createFullscreenHandoff);
  assert.equal(production.mountFullscreenLayout, fullscreenLayout.mountFullscreenLayout);
  assert.equal(typeof fullscreenLayout.mountFullscreenLayout, "function");
  for (const helper of ["FullscreenTerminal", "createFullscreenHarness", "fullscreenMounted"]) {
    assert.equal(helper in production, false);
  }
  assert.equal(typeof production.runDocumentReview, "function");
  assert.equal(typeof production.runLiveChoice, "function");
  assert.equal(typeof production.createMermaidMarkdownTransformer, "function");
  assert.equal(typeof production.prepareMermaidMarkdownRenderer, "function");
  assert.equal(typeof production.runMultiSelect, "function");
  assert.equal(typeof production.runModelSelector, "function");
  assert.equal(typeof production.runThinkingSelector, "function");
  assert.equal(typeof production.runQuestionnaire, "function");
  assert.equal(typeof production.runSecretInput, "function");
  assert.equal("createTuiHarness" in production, false);
  assert.equal("createRpcHarness" in production, false);
  assert.equal("callErrorReporter" in production, false);
  assert.equal("notifyInteractionError" in production, false);
  const internalReporterSpecifier = "@narumitw/pi-tui-kit/interaction-error";
  await assert.rejects(import(internalReporterSpecifier), /interaction-error.*not exported/u);
  assert.deepEqual(Object.keys(confirmation), ["runConfirmation"]);
  assert.deepEqual(Object.keys(customInteraction), ["runCustomInteraction"]);
  assert.deepEqual(Object.keys(documentReview), ["runDocumentReview"]);
  assert.deepEqual(Object.keys(editorStatusWidget), ["EditorStatusWidget"]);
  assert.deepEqual(Object.keys(floatingFocus).sort(), ["createFloatingFocus", "isMountedComponent"]);
  assert.deepEqual(Object.keys(floatingFrame).sort(), [
    "FloatingFrame",
    "floatingFocusStyles",
    "matchFloatingAdjustment",
  ]);
  assert.deepEqual(Object.keys(fullscreenHandoff), ["createFullscreenHandoff"]);
  assert.deepEqual(Object.keys(fullscreenLayout), ["mountFullscreenLayout"]);
  assert.deepEqual(Object.keys(interactionHints), ["formatInteractionHints"]);
  assert.deepEqual(Object.keys(liveChoice), ["runLiveChoice"]);
  assert.deepEqual(Object.keys(multiSelect), ["runMultiSelect"]);
  assert.deepEqual(Object.keys(questionnaire), ["runQuestionnaire"]);
  assert.deepEqual(Object.keys(selectors).sort(), ["runModelSelector", "runThinkingSelector"]);
  assert.deepEqual(Object.keys(task), ["runTask"]);
  assert.deepEqual(Object.keys(terminalDocument).sort(), ["hardWrapTerminalDocument", "sanitizeTerminalDocument"]);
  assert.deepEqual(Object.keys(terminalText), ["sanitizeTerminalText"]);
  assert.deepEqual(Object.keys(testing).sort(), [
    "FullscreenTerminal",
    "createFullscreenHarness",
    "createRpcHarness",
    "createTuiHarness",
    "fullscreenMounted",
  ]);

  const cacheRoot = path.resolve("node_modules/.cache");
  mkdirSync(cacheRoot, { recursive: true });
  const fixture = mkdtempSync(path.join(cacheRoot, "pi-tui-kit-package-export-"));
  t.onTestFinished(() => rmSync(fixture, { recursive: true, force: true }));
  writeFileSync(
    path.join(fixture, "usage.ts"),
    `import type { Theme } from "@earendil-works/pi-coding-agent";\n` +
      `import { EditorStatusWidget as RootEditorStatusWidget, HorizontalRule, type HorizontalRuleOptions, PI_EXTENSION_MENU_API_VERSION, type BrowseDetailDocument, type ChoiceScreen, type DocumentCopyAction, type DocumentCopyContext, type EditorStatusWidgetOptions, type InputScreen, type LiveChoiceItem, type MenuBrowseItem, type MultiSelectItem, type MultiSelectScreen, type QuestionnaireAnswer, type QuestionnaireQuestion, type ReviewFormat, type RunDocumentReviewOptions, type RunMultiSelectResult, type RunQuestionnaireResult, type RunSecretInputOptions } from "@narumitw/pi-tui-kit";\n` +
      `import { runConfirmation, type RunConfirmationResult } from "@narumitw/pi-tui-kit/confirmation";\n` +
      `import { runCustomInteraction, type RunCustomInteractionResult } from "@narumitw/pi-tui-kit/custom-interaction";\n` +
      `import { runDocumentReview, type DocumentReviewConfirmation, type DocumentCopyAction as FocusedCopyAction, type DocumentCopyContext as FocusedCopyContext } from "@narumitw/pi-tui-kit/document-review";\n` +
      `import { EditorStatusWidget } from "@narumitw/pi-tui-kit/editor-status-widget";\n` +
      `import { FloatingFrame, floatingFocusStyles, matchFloatingAdjustment, type FloatingViewport, type FloatingFrameOptions } from "@narumitw/pi-tui-kit/floating-frame";\n` +
      `import { matchesKey } from "@earendil-works/pi-tui";\n` +
      `declare const activeTheme: Theme;\n` +
      `declare const floatingOptions: FloatingFrameOptions;\n` +
      `const floating: import("@narumitw/pi-tui-kit").FloatingFrame = new FloatingFrame(floatingOptions);\n` +
      `const viewport: FloatingViewport = floating.viewport; floating.move(1, 1); floating.resize(1, 1); void viewport;\n` +
      `const styled: FloatingFrame = new FloatingFrame({ ...floatingOptions, ...floatingFocusStyles(activeTheme, () => styled.focused) });\n` +
      `const step = matchFloatingAdjustment("a", matchesKey, ["a", "d", "w", "s"]);\n` +
      `if (step) floating[step.kind](step.dx, step.dy);\n` +
      `import { createFullscreenHandoff, type FullscreenHandoff, type FullscreenHandoffOptions } from "@narumitw/pi-tui-kit/fullscreen-handoff";\n` +
      `declare const parent: import("@earendil-works/pi-tui").TUI;\n` +
      `import { mountFullscreenLayout, type FullscreenLayoutOptions, type MountedFullscreenLayout } from "@narumitw/pi-tui-kit/fullscreen-layout";\n` +
      `declare const alt: import("@earendil-works/pi-tui").ViewportTUI;\n` +
      `declare const layoutOptions: FullscreenLayoutOptions;\n` +
      `const mounted: MountedFullscreenLayout | undefined = mountFullscreenLayout(alt, layoutOptions);\n` +
      `mounted?.isCurrent(); mounted?.restore();\n` +
      `import { createFloatingFocus, isMountedComponent, type FloatingFocusOptions } from "@narumitw/pi-tui-kit/floating-focus";\n` +
      `import { createPasteGuard } from "@narumitw/pi-tui-kit/input-guard";\n` +
      `const guard: (data: string) => "input" | "prefix" | "paste" = createPasteGuard();\n` +
      `const focusOptions: FloatingFocusOptions = { matchesShortcut: data => guard(data) === "input" && matchesKey(data, "f6") };\n` +
      `if (isMountedComponent(parent, floating)) createFloatingFocus(parent, floating, focusOptions).dispose();\n` +
      `const handoffOptions: FullscreenHandoffOptions = { isCurrent: () => true, canRestoreParent: () => true };\n` +
      `const handoff: FullscreenHandoff<typeof parent> = createFullscreenHandoff(parent, handoffOptions);\n` +
      `void handoff.enter(() => parent); void handoff.restore();\n` +
      `// @ts-expect-error Child creation must be synchronous.\n` +
      `void handoff.enter(async () => parent);\n` +
      `import { formatInteractionHints, type FormatInteractionHintsOptions, type InteractionHint, type InteractionKeybindings } from "@narumitw/pi-tui-kit/interaction-hints";\n` +
      `import { runLiveChoice, type RunLiveChoiceResult } from "@narumitw/pi-tui-kit/live-choice";\n` +
      `import { runMultiSelect, type RunMultiSelectOptions } from "@narumitw/pi-tui-kit/multi-select";\n` +
      `import { runQuestionnaire, type RunQuestionnaireOptions } from "@narumitw/pi-tui-kit/questionnaire";\n` +
      `import { runModelSelector, runThinkingSelector, type ThinkingLevel } from "@narumitw/pi-tui-kit/selectors";\n` +
      `import { runTask, type RunTaskResult } from "@narumitw/pi-tui-kit/task";\n` +
      `import { hardWrapTerminalDocument, sanitizeTerminalDocument } from "@narumitw/pi-tui-kit/terminal-document";\n` +
      `import { sanitizeTerminalText } from "@narumitw/pi-tui-kit/terminal-text";\n` +
      `import { createRpcHarness, createTuiHarness } from "@narumitw/pi-tui-kit/testing";\n` +
      `const version: 25 = PI_EXTENSION_MENU_API_VERSION;\n` +
      `import { runEditor, type EditorHandoff, type RunEditorOptions, type RunEditorResult } from "@narumitw/pi-tui-kit";\n` +
      `const editorHandoff: EditorHandoff = {};\n` +
      `const editorOptions: RunEditorOptions = { title: "Prompt", prefill: "Draft", handoff: editorHandoff };\n` +
      `const edit = (ctx: Parameters<typeof runEditor>[0]): Promise<RunEditorResult> => runEditor(ctx, editorOptions); void edit;\n` +
      `const frame: import("@narumitw/pi-tui-kit").BoundedFrameOptions = { width: 20, maxRows: 3, rule: "─", title: [], content: ["row"] };\n` +
      `void (await import("@narumitw/pi-tui-kit")).renderBoundedFrame(frame);\n` +
      `const layout: import("@narumitw/pi-tui-kit").BoundedFrameLayout = (await import("@narumitw/pi-tui-kit")).renderBoundedFrameLayout(frame);\n` +
      `const mapping: import("@narumitw/pi-tui-kit").BoundedFrameContentRow | undefined = layout.contentRows[0];\n` +
      `import { canonicalizeConfiguredKey } from "@narumitw/pi-tui-kit/key-syntax";\n` +
      `import { createFramedSettingsMouseRouter, type FramedSettingsMouseLayout, type FramedSettingsMouseRouter } from "@narumitw/pi-tui-kit";\n` +
      `const canonicalKey: import("@earendil-works/pi-tui").KeyId | undefined = canonicalizeConfiguredKey("ctrl++");\n` +
      `declare const list: import("@earendil-works/pi-tui").SettingsList;\n` +
      `const router: FramedSettingsMouseRouter = createFramedSettingsMouseRouter((event) => list.handleMouse(event));\n` +
      `const geometry: FramedSettingsMouseLayout = { width: 20, nativeHeight: 1, rows: layout.contentRows };\n` +
      `router.setLayout(geometry); router.clear();\n` +
      `void mapping; void canonicalKey;\n` +
      `const keybindings: InteractionKeybindings<"confirm"> = { getKeys: () => ["return"] };\n` +
      `const hints: InteractionHint<"confirm">[] = [{ bindings: ["confirm"], label: sanitizeTerminalText("apply") }];\n` +
      `const hintOptions: FormatInteractionHintsOptions = { separator: "·" };\n` +
      `const formattedHints = formatInteractionHints(keybindings, hints, hintOptions);\n` +
      `const ruleOptions: HorizontalRuleOptions = { label: "Status", labelAlignment: "left", paddingX: 1 };\n` +
      `const rule = new HorizontalRule(ruleOptions);\n` +
      `const theme = { fg: (_role: string, text: string) => text } as Pick<Theme, "fg">;\n` +
      `const widgetOptions: EditorStatusWidgetOptions = { theme, name: "Plan", renderLabel: (width) => width > 20 ? "Plan · Ready" : "Plan", renderCollapsedBody: () => ["/plan"], renderBody: () => ["Ready"] };\n` +
      `const widget = new EditorStatusWidget(widgetOptions);\n` +
      `const rootWidget = new RootEditorStatusWidget(widgetOptions);\n` +
      `const markdown: ReviewFormat = { kind: "markdown", renderLatex: false, renderMermaid: true };\n` +
      `const copy: DocumentCopyAction = { label: "Copy raw source", onCopy: async (context: DocumentCopyContext) => { const source: string = context.content; const id: string | undefined = context.itemId; const signal: AbortSignal = context.signal; void source; void id; void signal; } };\n` +
      `const focusedCopy: FocusedCopyAction = copy; const focusedContext: FocusedCopyContext = { content: "raw", signal: new AbortController().signal }; void focusedCopy; void focusedContext;\n` +
      `const document: BrowseDetailDocument = { content: "# Formula\\n\\n$x^2$", format: markdown, copy };\n` +
      `const item: MenuBrowseItem = { id: "one", label: "One", detailDocument: document };\n` +
      `const safeDocument = sanitizeTerminalDocument("one\\ntwo");\n` +
      `const wrappedDocument = hardWrapTerminalDocument(safeDocument, 20);\n` +
      `const choice: LiveChoiceItem = { id: "active", label: "Active", searchText: "ready", confirmationDisabled: true, confirmationDisabledReason: "Already active" };\n` +
      `const screen: ChoiceScreen<"select"> = { kind: "choice", title: "Records", enableSearch: true, items: [{ id: "one", label: "One", searchText: "alias" }], action: "select" };\n` +
      `const input: InputScreen<"save"> = { kind: "input", title: "Name", initialValue: "draft", action: "save" };\n` +
      `const secret: RunSecretInputOptions = { title: "Token", required: false };\n` +
      `const question: QuestionnaireQuestion<"scope"> = { id: "scope", header: "Scope", prompt: "How broad?", options: [{ label: "Small" }] };\n` +
      `const answer: QuestionnaireAnswer<"scope"> = { questionId: "scope", answer: "Small", wasCustom: false, optionIndex: 1 };\n` +
      `const questionnaireResult: RunQuestionnaireResult<"scope"> = { kind: "submitted", answers: [answer] };\n` +
      `const reviewConfirmation: DocumentReviewConfirmation = { label: "Apply" };\n` +
      `const reviewOptions: RunDocumentReviewOptions = { title: "Review", content: "body", presentation: "floating", confirmation: reviewConfirmation, copy };\n` +
      `const multiItem: MultiSelectItem<"read"> = { id: "read", label: "Read" };\n` +
      `const pinned: MultiSelectScreen<"tools", "toggle" | "apply"> = { kind: "multiSelect", title: "Tools", items: [], action: "toggle", actions: [{ id: "apply", label: "Apply", action: "apply" }], pinnedActionId: "apply" };\n` +
      `void pinned;\n` +
      `const multiOptions: RunMultiSelectOptions<typeof multiItem> = { title: "Tools", items: [multiItem] };\n` +
      `const multiResult: RunMultiSelectResult<"read"> = { kind: "completed", selectedItemIds: ["read"] };\n` +
      `const confirmationResult: RunConfirmationResult = { kind: "confirmed" };\n` +
      `const customResult: RunCustomInteractionResult<number> = { kind: "completed", value: 1 };\n` +
      `const liveResult: RunLiveChoiceResult<"active"> = { kind: "selected", itemId: "active" };\n` +
      `const questionnaireOptions: RunQuestionnaireOptions<"scope"> = { questions: [question], allowNotes: true, confirmNoteDiscard: true };\n` +
      `const taskResult: RunTaskResult<number> = { kind: "completed", value: 1 };\n` +
      `const thinking: ThinkingLevel = "high";\n` +
      `void version;\nvoid safeDocument;\nvoid wrappedDocument;\nvoid formattedHints;\nvoid rule.render(80);\nvoid widget.render(80);\nvoid rootWidget.render(80);\nvoid item;\nvoid choice;\nvoid screen;\nvoid input;\nvoid secret;\nvoid question;\nvoid questionnaireResult;\nvoid reviewOptions;\nvoid multiOptions;\nvoid multiResult;\nvoid confirmationResult;\nvoid customResult;\nvoid liveResult;\nvoid questionnaireOptions;\nvoid taskResult;\nvoid thinking;\nvoid runConfirmation;\nvoid runCustomInteraction;\nvoid runDocumentReview;\nvoid runLiveChoice;\nvoid runMultiSelect;\nvoid runQuestionnaire;\nvoid runModelSelector;\nvoid runThinkingSelector;\nvoid runTask;\nvoid createTuiHarness();\nvoid createRpcHarness([]);\n`,
  );
  writeFileSync(
    path.join(fixture, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        target: "ES2024",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        strict: true,
        noEmit: true,
        skipLibCheck: true,
      },
      include: ["usage.ts"],
    }),
  );
  const tsc = path.resolve("node_modules/.bin/tsc");
  execFileSync(tsc, ["-p", path.join(fixture, "tsconfig.json")], {
    cwd: packageRoot,
    stdio: "pipe",
  });
});
