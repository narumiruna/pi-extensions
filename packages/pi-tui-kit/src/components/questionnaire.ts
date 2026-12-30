import { stripVTControlCharacters } from "node:util";
import type { ExtensionUIContext, KeybindingsManager, Theme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  type EditorTheme,
  type Focusable,
  isKeyRelease,
  isKeyRepeat,
  Key,
  matchesKey,
  parseKey,
  sliceByColumn,
  type TUI,
  type TuiMouseEvent,
  type TuiMouseEventResult,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";
import { renderBoundedFrameLayout } from "../bounded-frame.js";
import { HorizontalRule } from "../horizontal-rule.js";
import { createPasteGuard } from "../input-guard.js";
import type { QuestionnaireAnswer, QuestionnaireLabels, QuestionnaireQuestion } from "../questionnaire.js";
import { sanitizeTerminalText } from "../terminal-text.js";
import type { MenuCloseReason } from "../types.js";
import { componentKeyAvailable, componentKeybindings } from "./host-input.js";
import { isBidiControl, RawPreservingEditor } from "./questionnaire-editor.js";
import { componentRows } from "./rendering.js";

type AnswerAction = "select" | "note";
type EditorFactory = NonNullable<ReturnType<ExtensionUIContext["getEditorComponent"]>>;

const BRACKETED_PASTE_START = "\u001b[200~";

export type QuestionnaireInteractionValue<QuestionId extends string> =
  { kind: "submitted"; answers: QuestionnaireAnswer<QuestionId>[] } | { kind: "closed"; reason: MenuCloseReason };

export interface QuestionnaireComponentOptions<QuestionId extends string> {
  questions: readonly QuestionnaireQuestion<QuestionId>[];
  allowCustomAnswer: boolean;
  allowNotes: boolean;
  confirmNoteDiscard?: boolean;
  maxTextLength?: number;
  labels: QuestionnaireLabels;
  tui: TUI;
  theme: Theme;
  keybindings: KeybindingsManager;
  editorFactory?: EditorFactory;
  isCurrent(): boolean;
  onDone(value: QuestionnaireInteractionValue<QuestionId>): void;
}

export class QuestionnaireComponent<QuestionId extends string> implements Component, Focusable {
  private readonly options: QuestionnaireComponentOptions<QuestionId>;
  private readonly border: HorizontalRule;
  private editor: RawPreservingEditor;
  private readonly createEditor: () => RawPreservingEditor;
  private editorGeneration = 0;
  private readonly retiredEditors = new Set<RawPreservingEditor>();
  private readonly answers: Array<QuestionnaireAnswer<QuestionId> | undefined>;
  private readonly selectedOptions: number[];
  private page = 0;
  private confirmation: { action: AnswerAction; change: boolean } | undefined;
  private readonly pasteGuard = createPasteGuard();
  private editorKind: "answer" | "note" | undefined;
  private readonly editorOwnedKeys = new Map<string, RawPreservingEditor>();
  private message: string | undefined;
  private finished = false;
  private disposed = false;
  private _focused = false;
  private localOptionRows = new Map<number, number>();
  private optionByFrameRow = new Map<number, number>();
  private localEditorRegion: { start: number; end: number; width: number } | undefined;
  private editorRegion: { start: number; end: number; width: number; xOffset: number } | undefined;
  private mousePress: { option: number; event: TuiMouseEvent; rows: number } | "cancelled" | undefined;
  private renderedWidth = 0;

  constructor(options: QuestionnaireComponentOptions<QuestionId>) {
    this.options = options;
    this.border = new HorizontalRule({
      ruleStyle: (text) => options.theme.fg("border", text),
    });
    this.answers = options.questions.map(() => undefined);
    this.selectedOptions = options.questions.map(() => 0);
    const editorTheme: EditorTheme = {
      borderColor: (text) => options.theme.fg("accent", text),
      selectList: {
        selectedPrefix: (text) => options.theme.fg("accent", text),
        selectedText: (text) => options.theme.fg("accent", text),
        description: (text) => options.theme.fg("muted", text),
        scrollInfo: (text) => options.theme.fg("dim", text),
        noMatch: (text) => options.theme.fg("warning", text),
      },
    };
    this.createEditor = () =>
      new RawPreservingEditor(options.tui, editorTheme, options.keybindings, options.editorFactory);
    this.editor = this.createEditor();
  }

  get wantsKeyRelease(): boolean | undefined {
    return this.editor.wantsKeyRelease || this.editorOwnedKeys.size > 0 || undefined;
  }

  get focused(): boolean {
    return this._focused;
  }

  set focused(value: boolean) {
    this._focused = value;
    this.editor.focused = value && this.editorKind !== undefined;
  }

  render(width: number): string[] {
    if (!Number.isFinite(width) || width < 1) {
      this.clearMouseLayout();
      return [];
    }
    const safeWidth = Math.floor(width);
    const press = this.mousePress;
    if (
      press &&
      press !== "cancelled" &&
      (press.event.width !== safeWidth || press.rows !== this.options.tui.terminal.rows)
    ) {
      this.cancelMousePress();
    }
    this.renderedWidth = safeWidth;
    const padding = safeWidth > 1 ? " " : "";
    const contentWidth = Math.max(1, safeWidth - visibleWidth(padding));
    const border = this.border.render(safeWidth)[0] ?? "";
    this.localOptionRows = new Map();
    this.localEditorRegion = undefined;
    if (this.confirmation) return this.renderConfirmation(safeWidth, border);
    const lines = [border, "", ...this.renderHeader(contentWidth), ""];
    const bodyStart = lines.length;
    if (this.isReviewPage()) lines.push(...this.renderReview(contentWidth));
    else lines.push(...this.renderQuestion(contentWidth));
    this.optionByFrameRow = new Map([...this.localOptionRows].map(([row, option]) => [bodyStart + row, option]));
    const localEditorRegion = this.renderedLocalEditorRegion();
    this.editorRegion = localEditorRegion
      ? {
          start: bodyStart + localEditorRegion.start,
          end: bodyStart + localEditorRegion.end,
          width: localEditorRegion.width,
          xOffset: visibleWidth(padding),
        }
      : undefined;
    const message = !this.editorKind && this.wouldDiscardNote() ? "Change requires confirmation." : this.message;
    if (message) {
      lines.push(...hardWrap(this.options.theme.fg("warning", message), contentWidth));
    }
    lines.push("", ...wrapHintGroups(this.renderHintGroups(), contentWidth), "", border);
    return lines.map((line) => {
      if (!line || line === border) return line;
      return `${padding}${truncateToWidth(line, contentWidth)}`;
    });
  }

  handleInput(data: string): void {
    if (this.finished) return;
    if (!this.options.isCurrent()) {
      this.finish({ kind: "closed", reason: "back" });
      return;
    }
    const pasted = this.options.confirmNoteDiscard && this.pasteGuard(data) === "paste";
    if (this.editorKind && (this.editor.isPasting || data.includes(BRACKETED_PASTE_START))) {
      this.editor.handleInput(data);
      this.options.tui.requestRender();
      return;
    }
    if (!this.editorKind && pasted) return;
    const key = editorKeyIdentity(data);
    const release = key !== undefined && isKeyRelease(data);
    if (
      release ||
      (key !== undefined &&
        isKeyRepeat(data) &&
        (this.editorOwnedKeys.has(key) || (this.editorKind && this.editor.wantsKeyRelease)))
    ) {
      const owner = key === undefined ? undefined : this.editorOwnedKeys.get(key);
      if (owner && key !== undefined) {
        if (release) this.editorOwnedKeys.delete(key);
        owner.handleInput(data);
        this.releaseRetiredEditors();
        this.options.tui.requestRender();
      }
      return;
    }
    this.cancelMousePress();
    if (matchesKey(data, Key.ctrl("c"))) {
      this.finish({ kind: "closed", reason: "close" });
      return;
    }
    const { keybindings } = this.options;
    const customEditing = this.editorKind && this.options.editorFactory;
    if (
      this.options.confirmNoteDiscard &&
      !customEditing &&
      isKeyRepeat(data) &&
      (this.confirmation ||
        keybindings.matches(data, "tui.select.cancel") ||
        keybindings.matches(data, this.editorKind ? "tui.input.submit" : "tui.select.confirm"))
    )
      return;
    if (!customEditing && keybindings.matches(data, "tui.select.cancel")) {
      if (this.confirmation) {
        this.resolveConfirmation(false);
        this.options.tui.requestRender();
      } else this.finish({ kind: "closed", reason: "back" });
      return;
    }
    if (this.editorKind) this.handleEditorInput(data);
    else this.handlePageInput(data);
    this.options.tui.requestRender();
  }

  handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
    if (this.finished || event.width !== this.renderedWidth) return undefined;
    if (!this.options.isCurrent()) {
      this.finish({ kind: "closed", reason: "back" });
      return { handled: true };
    }
    const press = event.type === "click" || event.type === "release" ? this.mousePress : undefined;
    if (event.type === "press" || event.type === "click") this.mousePress = undefined;
    if (event.type === "drag") this.cancelMousePress();
    if (press === "cancelled") return undefined;
    const editorRegion = this.editorRegion;
    if (this.editorKind && editorRegion && event.y >= editorRegion.start && event.y < editorRegion.end) {
      const result = this.editor.handleMouse({
        ...event,
        x: event.x - editorRegion.xOffset,
        y: event.y - editorRegion.start,
        width: editorRegion.width,
        height: editorRegion.end - editorRegion.start,
      });
      return result ? { ...result, focus: true } : undefined;
    }
    if (this.editorKind) return undefined;
    const option = this.optionByFrameRow.get(event.y);
    if (option === undefined || event.x < 0 || event.x >= event.width || event.y >= event.height) return undefined;
    if (event.type === "move") return { handled: true };
    const guarded = this.options.confirmNoteDiscard && Boolean(this.answers[this.page]?.note);
    const released = this.options.confirmNoteDiscard && event.type === "click" && event.button === "none" && press;
    if (event.button !== "left" && !released) return undefined;
    if (this.confirmation && (event.alt || event.ctrl || event.shift)) return undefined;
    if (event.type === "press") {
      this.mousePress = { option, event, rows: this.options.tui.terminal.rows };
      if (guarded) return { handled: true, focus: true, render: false };
      const changed = this.selectedOptions[this.page] !== option;
      this.selectedOptions[this.page] = option;
      if (changed) this.options.tui.requestRender();
      return { handled: true, focus: true, render: changed };
    }
    if (event.type === "click") {
      if (this.confirmation && !press) return undefined;
      if (this.options.confirmNoteDiscard && (event.clickCount ?? 1) > 1) return undefined;
      if (
        guarded &&
        press &&
        (press.option !== option ||
          press.event.x !== event.x ||
          press.event.y !== event.y ||
          press.event.screenX !== event.screenX ||
          press.event.screenY !== event.screenY)
      )
        return undefined;
      if (this.confirmation) this.resolveConfirmation(option === 1);
      else {
        this.selectedOptions[this.page] = press?.option ?? option;
        this.submitPage();
      }
      this.options.tui.requestRender();
      return { handled: true, render: true };
    }
    return undefined;
  }

  invalidate(): void {
    this.clearMouseLayout();
    this.border.invalidate();
    this.editor.invalidate();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.finished = true;
    this.clearMouseLayout();
    this.editorOwnedKeys.clear();
    this.editor.dispose();
    for (const editor of this.retiredEditors) editor.dispose();
    this.retiredEditors.clear();
  }

  private handleEditorInput(data: string): void {
    if (this.options.editorFactory) {
      const key = editorKeyIdentity(data);
      if (this.editor.wantsKeyRelease && key !== undefined) this.editorOwnedKeys.set(key, this.editor);
      this.editor.handleInput(data);
      return;
    }
    const keybindings = this.options.keybindings;
    if (keybindings.matches(data, "tui.input.newLine")) {
      this.editor.handleInput(data);
    } else if (keybindings.matches(data, "tui.input.submit")) {
      this.submitEditor(this.editor.getExpandedText());
    } else {
      this.editor.handleInput(data);
    }
  }

  private handlePageInput(data: string): void {
    const keybindings = this.options.keybindings;
    if (keybindings.matches(data, "tui.select.up")) {
      if (!this.isReviewPage()) this.moveSelection(-1);
      return;
    }
    if (keybindings.matches(data, "tui.select.down")) {
      if (!this.isReviewPage()) this.moveSelection(1);
      return;
    }
    if (keybindings.matches(data, "tui.select.confirm")) {
      this.submitPage();
      return;
    }
    if (keybindings.matches(data, "tui.input.tab")) {
      if (!this.confirmation) this.movePage(1);
      return;
    }
    if (data === "k") {
      if (!this.isReviewPage()) this.moveSelection(-1);
      return;
    }
    if (data === "j") {
      if (!this.isReviewPage()) this.moveSelection(1);
      return;
    }
    if (this.confirmation) return;
    if (matchesKey(data, Key.right)) {
      this.movePage(1);
      return;
    }
    if (matchesKey(data, Key.shift("tab")) || matchesKey(data, Key.left)) {
      this.movePage(-1);
      return;
    }
    if (this.options.allowNotes && noteShortcutAvailable(keybindings) && data.toLowerCase() === "n") {
      if (this.isReviewPage()) this.message = "Return to a question to add or edit its note.";
      else this.chooseAnswer("note");
    }
  }

  private renderHintGroups(): string[] {
    const { theme, tui } = this.options;
    const keybindings = componentKeybindings(tui, this.options.keybindings);
    const cancel = cancelHint(theme, keybindings);
    if (this.editorKind) {
      if (this.options.editorFactory) {
        return [theme.fg("muted", "Use editor keybindings"), rawKeyHint(theme, "Ctrl+C", "cancel")];
      }
      return [
        keybindingHint(
          theme,
          keybindings,
          "tui.input.submit",
          this.editorKind === "answer" && !this.hasReviewPage() ? "submit" : "save",
        ),
        keybindingHint(theme, keybindings, "tui.input.newLine", "newline"),
        cancel,
      ];
    }
    const questions = this.hasReviewPage()
      ? rawKeyHint(
          theme,
          questionNavigationKeys(keybindings, (key) => componentKeyAvailable(tui, key)),
          "questions",
        )
      : "";
    if (this.isReviewPage()) {
      return [keybindingHint(theme, keybindings, "tui.select.confirm", "submit"), cancel, questions];
    }
    return [
      rawKeyHint(theme, selectionNavigationKeys(keybindings), "navigate"),
      keybindingHint(theme, keybindings, "tui.select.confirm", this.hasReviewPage() ? "select" : "submit"),
      cancel,
      questions,
      ...(this.options.allowNotes && noteShortcutAvailable(keybindings) && componentKeyAvailable(tui, "n")
        ? [rawKeyHint(theme, "n", "note")]
        : []),
    ];
  }

  private movePage(delta: number): void {
    const pageCount = this.options.questions.length + Number(this.hasReviewPage());
    this.page = (this.page + delta + pageCount) % pageCount;
    this.restoreSelection();
    this.clearMouseLayout();
    this.message = undefined;
  }

  private restoreSelection(): void {
    const answer = this.answers[this.page];
    const question = this.options.questions[this.page];
    if (answer?.wasCustom && question) {
      this.selectedOptions[this.page] = question.options.length;
    } else if (answer?.optionIndex !== undefined) {
      this.selectedOptions[this.page] = answer.optionIndex - 1;
    }
  }

  private renderHeader(width: number): string[] {
    if (!this.hasReviewPage()) {
      const question = this.options.questions[0];
      if (!question) return [];
      const header = sanitizeQuestionnaireText(question.header) || "Question 1";
      return [this.options.theme.fg("muted", truncateToWidth(header, width, "…"))];
    }
    return this.renderTabs(width);
  }

  private renderTabs(width: number): string[] {
    const reviewTab = sanitizeQuestionnaireText(this.options.labels.reviewTab) || "Review";
    const tabs = [
      ...this.options.questions.map((question, index) => {
        const label = sanitizeQuestionnaireText(question.header) || `Question ${index + 1}`;
        const answered = this.answers[index] ? "✓ " : "";
        return this.page === index ? `[${answered}${label}]` : `${answered}${label}`;
      }),
      ...(this.hasReviewPage() ? [this.isReviewPage() ? `[${reviewTab}]` : reviewTab] : []),
    ];
    const lines: string[] = [];
    let line = "";
    for (const tab of tabs) {
      const boundedTab = truncateToWidth(tab, width, "…");
      const candidate = line ? `${line}  ${boundedTab}` : boundedTab;
      if (line && visibleWidth(candidate) > width) {
        lines.push(this.options.theme.fg("accent", line));
        line = boundedTab;
      } else {
        line = candidate;
      }
    }
    if (line) lines.push(this.options.theme.fg("accent", line));
    return lines;
  }

  private renderQuestion(width: number): string[] {
    const question = this.options.questions[this.page];
    if (!question) return [];
    const lines = hardWrap(
      this.options.theme.fg("accent", this.options.theme.bold(sanitizeQuestionnaireText(question.prompt))),
      width,
    );
    lines.push("");
    question.options.forEach((option, index) => {
      const selected = this.selectedOptions[this.page] === index;
      const cursor = selected ? "→" : " ";
      const label = `${cursor} ${index + 1}. ${sanitizeQuestionnaireText(option.label)}`;
      const chosen = this.answers[this.page]?.optionIndex === index + 1;
      const description = option.description ? ` — ${sanitizeQuestionnaireText(option.description)}` : "";
      const line = selected
        ? this.options.theme.fg("accent", `${label}${chosen ? " ✓" : ""}${description}`)
        : `${this.options.theme.fg("text", label)}${
            chosen ? this.options.theme.fg("success", " ✓") : ""
          }${description ? this.options.theme.fg("muted", description) : ""}`;
      const rendered = hardWrapWithIndent(line, width, visibleWidth(`${cursor} ${index + 1}. `));
      const start = lines.length;
      lines.push(...rendered);
      for (let row = start; row < start + rendered.length; row += 1) this.localOptionRows.set(row, index);
    });
    if (this.options.allowCustomAnswer) {
      const custom = this.renderCustomOption(question);
      const start = lines.length;
      lines.push(...custom);
      for (let row = start; row < start + custom.length; row += 1) {
        this.localOptionRows.set(row, question.options.length);
      }
    }
    const answer = this.answers[this.page];
    if (answer?.wasCustom) {
      lines.push(...labeledRaw(this.options.labels.answer, answer.answer, width, this.options.theme));
    }
    if (answer?.note) {
      lines.push(...labeledRaw(this.options.labels.note, answer.note, width, this.options.theme));
    }
    if (this.editorKind) {
      lines.push(
        "",
        this.options.theme.fg(
          "accent",
          sanitizeQuestionnaireText(
            this.editorKind === "answer" ? this.options.labels.customAnswer : this.options.labels.optionalNote,
          ),
        ),
      );
      const editorLines = this.editor.render(width);
      const start = lines.length;
      lines.push(...editorLines);
      this.localEditorRegion = { start, end: start + editorLines.length, width };
    }
    return lines;
  }

  private renderCustomOption(question: QuestionnaireQuestion<QuestionId>): string[] {
    const customIndex = question.options.length;
    const selected = this.selectedOptions[this.page] === customIndex;
    const cursor = selected ? "→" : " ";
    const label = `${cursor} ${customIndex + 1}. ${sanitizeQuestionnaireText(this.options.labels.otherOption)}`;
    const chosen = this.answers[this.page]?.wasCustom === true;
    return [
      selected
        ? this.options.theme.fg("accent", `${label}${chosen ? " ✓" : ""}`)
        : `${this.options.theme.fg("text", label)}${chosen ? this.options.theme.fg("success", " ✓") : ""}`,
    ];
  }

  private renderConfirmation(width: number, rule: string): string[] {
    const { theme, tui, labels } = this.options;
    const answer = this.answers[this.page];
    const question = this.options.questions[this.page];
    if (!answer || !question || !this.confirmation) return [];
    const selected = this.selectedOptions[this.page] ?? 0;
    const from = answer.optionIndex ?? question.options.length + 1;
    const target = question.options[selected]?.label ?? labels.otherOption;
    const details = [
      `From: ${from}. ${sanitizeTerminalText(answer.answer)}`,
      `To: ${selected + 1}. ${sanitizeTerminalText(target)}`,
      `${sanitizeTerminalText(labels.note)}: ${sanitizeTerminalText(answer.note ?? "")}`,
      "",
    ].map((line) => theme.fg("text", truncateToWidth(` ${line}`, width, "…")));
    const focused = Number(this.confirmation.change);
    const choices = ["Keep answer and note", "Change answer and delete note"].map((label, index) =>
      index === focused ? theme.fg("accent", ` → ${label}`) : theme.fg("text", `   ${label}`),
    );
    const keys = componentKeybindings(tui, this.options.keybindings, false, "ctrl+c");
    const confirm = keybindingHint(theme, keys, "tui.select.confirm", "choose");
    const hints = wrapHintGroups(
      [
        rawKeyHint(theme, selectionNavigationKeys(keys), "navigate"),
        confirm,
        keybindingHint(theme, keys, "tui.select.cancel", "keep"),
        rawKeyHint(theme, "Ctrl+C", "cancel"),
      ],
      Math.max(1, width - 1),
    );
    const focusedRow = details.length + focused;
    const frame = renderBoundedFrameLayout({
      width,
      maxRows: componentRows(tui.terminal.rows),
      rule,
      title: [theme.fg("warning", " Change answer and delete this note?")],
      content: [...details, ...choices],
      hints: hints.map((line) => ` ${line}`),
      compactHint: confirm,
      focusedRow,
      priorityRows: [focusedRow, details.length + 1 - focused, 0, 1, 2],
    });
    this.optionByFrameRow.clear();
    for (const { contentIndex, frameIndex } of frame.contentRows) {
      if (contentIndex >= details.length) this.optionByFrameRow.set(frameIndex, contentIndex - details.length);
    }
    return frame.lines;
  }

  private renderReview(width: number): string[] {
    const reviewTitle = sanitizeQuestionnaireText(this.options.labels.reviewTitle) || "Review answers";
    const lines = [this.options.theme.fg("accent", this.options.theme.bold(reviewTitle)), ""];
    const noteLabel = sanitizeQuestionnaireText(this.options.labels.note) || "Note";
    this.options.questions.forEach((question, index) => {
      const answer = this.answers[index];
      const header = sanitizeQuestionnaireText(question.header) || `Question ${index + 1}`;
      const optionIndex = answer?.optionIndex;
      const choice = optionIndex === undefined || answer?.wasCustom ? "" : ` (Option ${optionIndex})`;
      const label = `${index + 1}. ${header}${choice}`;
      const summary = ` — ${inlineSummary(answer?.answer ?? "Unanswered")}${
        answer?.note ? ` · ${noteLabel}: ${inlineSummary(answer.note)}` : ""
      }`;
      const line = `${this.options.theme.fg("text", label)}${this.options.theme.fg("muted", summary)}`;
      lines.push(...hardWrapWithIndent(line, width, visibleWidth(`${index + 1}. `)));
    });
    return lines;
  }

  private moveSelection(delta: number): void {
    if (this.confirmation) {
      this.confirmation.change = !this.confirmation.change;
      return;
    }
    const question = this.options.questions[this.page];
    const optionCount = (question?.options.length ?? 0) + Number(this.options.allowCustomAnswer);
    if (optionCount === 0) return;
    this.selectedOptions[this.page] = ((this.selectedOptions[this.page] ?? 0) + delta + optionCount) % optionCount;
  }

  private submitPage(): void {
    if (this.confirmation) {
      this.resolveConfirmation(this.confirmation.change);
      return;
    }
    if (this.isReviewPage()) {
      if (this.answers.some((answer) => !answer)) {
        this.message = "Answer every question before submitting.";
        return;
      }
      this.finish({
        kind: "submitted",
        answers: this.answers.filter((answer): answer is QuestionnaireAnswer<QuestionId> => answer !== undefined),
      });
      return;
    }
    this.chooseAnswer("select");
  }

  private wouldDiscardNote(): boolean {
    const answer = this.answers[this.page];
    if (!this.options.confirmNoteDiscard || !answer?.note) return false;
    const selected = this.selectedOptions[this.page] ?? 0;
    return answer.wasCustom
      ? selected !== this.options.questions[this.page]?.options.length
      : answer.optionIndex !== selected + 1;
  }

  private chooseAnswer(action: AnswerAction): void {
    if (this.wouldDiscardNote()) {
      this.confirmation = { action, change: false };
      this.clearMouseLayout();
      this.message = undefined;
      return;
    }
    this.applyAnswer(action);
  }

  private resolveConfirmation(change: boolean): void {
    const pending = this.confirmation;
    if (!pending) return;
    this.confirmation = undefined;
    this.clearMouseLayout();
    if (change) this.applyAnswer(pending.action);
    else this.restoreSelection();
  }

  private applyAnswer(action: AnswerAction): void {
    const question = this.options.questions[this.page];
    if (!question) return;
    const selected = this.selectedOptions[this.page] ?? 0;
    let answer = this.answers[this.page];
    if (this.options.allowCustomAnswer && selected === question.options.length) {
      if (action === "select" || !answer?.wasCustom) {
        this.beginEditor("answer", answer?.wasCustom ? answer.answer : "");
        return;
      }
    } else {
      const option = question.options[selected];
      if (!option) return;
      answer = answerFor(question.id, option.label, {
        wasCustom: false,
        optionIndex: selected + 1,
        note: answer?.optionIndex === selected + 1 ? answer.note : undefined,
      });
      this.answers[this.page] = answer;
    }
    if (action === "note") this.beginEditor("note", answer.note ?? "");
    else this.advance();
  }

  private releaseRetiredEditors(): void {
    const owners = new Set(this.editorOwnedKeys.values());
    for (const editor of this.retiredEditors) {
      if (owners.has(editor)) continue;
      this.retiredEditors.delete(editor);
      editor.dispose();
    }
  }

  private beginEditor(kind: "answer" | "note", value: string | undefined): void {
    this.clearMouseLayout();
    if (this.editorGeneration > 0) {
      const next = this.createEditor();
      this.retiredEditors.add(this.editor);
      this.editor = next;
      this.releaseRetiredEditors();
    }
    const generation = ++this.editorGeneration;
    this.editor.onChange = () => {
      if (!this.finished && generation === this.editorGeneration && this.editorKind) this.message = undefined;
    };
    this.editor.onSubmit = (text) => {
      if (generation === this.editorGeneration) this.submitEditor(text);
    };
    this.editorKind = kind;
    this.editor.setText(value ?? "");
    this.editor.focused = this._focused;
    this.message = undefined;
  }

  private submitEditor(value: string): void {
    if (this.finished || !this.editorKind) return;
    if (!this.options.isCurrent()) {
      this.finish({ kind: "closed", reason: "back" });
      return;
    }
    if (this.options.maxTextLength !== undefined && value.length > this.options.maxTextLength) {
      this.editor.setText(value);
      this.message = `${this.editorKind === "answer" ? "Answer" : "Note"} must be ${formatLimit(
        this.options.maxTextLength,
      )} characters or fewer.`;
      this.options.tui.requestRender();
      return;
    }
    const index = this.page;
    if (this.editorKind === "answer") {
      if (!value.trim()) {
        this.editor.setText(value);
        this.message = "Custom answer cannot be empty.";
        this.options.tui.requestRender();
        return;
      }
      const question = this.options.questions[index];
      if (!question) return;
      const previous = this.answers[index];
      this.answers[index] = answerFor(question.id, value, {
        wasCustom: true,
        note: previous?.wasCustom ? previous.note : undefined,
      });
      this.editor.setText("");
      this.editorKind = undefined;
      this.editor.focused = false;
      this.advance();
      if (!this.finished) this.options.tui.requestRender();
      return;
    }
    const answer = this.answers[index];
    if (answer) answer.note = value.trim() ? value : undefined;
    this.clearMouseLayout();
    this.editor.setText("");
    this.editorKind = undefined;
    this.editor.focused = false;
    this.message = value.trim() ? "Note saved." : "Note cleared.";
    this.options.tui.requestRender();
  }

  private advance(): void {
    if (!this.hasReviewPage()) {
      const answers = this.answers.filter((answer): answer is QuestionnaireAnswer<QuestionId> => answer !== undefined);
      this.finish({ kind: "submitted", answers });
      return;
    }
    this.clearMouseLayout();
    this.page = Math.min(this.page + 1, this.options.questions.length);
    this.message = undefined;
  }

  private hasReviewPage(): boolean {
    return this.options.questions.length > 1;
  }

  private isReviewPage(): boolean {
    return this.hasReviewPage() && this.page === this.options.questions.length;
  }

  private finish(value: QuestionnaireInteractionValue<QuestionId>): void {
    if (this.finished) return;
    this.finished = true;
    this.clearMouseLayout();
    this.editor.focused = false;
    this.options.onDone(value);
  }

  private renderedLocalEditorRegion(): { start: number; end: number; width: number } | undefined {
    return this.localEditorRegion;
  }

  private cancelMousePress(): void {
    if (this.mousePress) this.mousePress = "cancelled";
  }

  private clearMouseLayout(): void {
    this.renderedWidth = 0;
    this.cancelMousePress();
    this.localOptionRows.clear();
    this.optionByFrameRow.clear();
    this.localEditorRegion = undefined;
    this.editorRegion = undefined;
  }
}

function editorKeyIdentity(data: string): string | undefined {
  const withoutModifiers = data.replace(/;\d+(?::[123])?([u~ABCDHF])$/u, ";1$1");
  const named = parseKey(data) ?? parseKey(withoutModifiers);
  if (named !== undefined) return named.replace(/^(?:(?:shift|ctrl|alt|super)\+)+/u, "");
  const csi = withoutModifiers.startsWith("\u001b[")
    ? withoutModifiers.slice(2).match(/^(\d+)(?::\d*)?(?::(\d+))?(?:;\d+)?(?::[123])?([u~ABCDHF])$/u)
    : undefined;
  return csi ? `${csi[3]}:${csi[2] ?? csi[1]}` : undefined;
}

function sanitizeQuestionnaireText(value: string): string {
  return [...stripVTControlCharacters(value)]
    .map((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint <= 0x1f ||
        (codePoint >= 0x7f && codePoint <= 0x9f) ||
        codePoint === 0x2028 ||
        codePoint === 0x2029 ||
        isBidiControl(codePoint)
        ? " "
        : character;
    })
    .join("");
}

function answerFor<QuestionId extends string>(
  questionId: QuestionId,
  answer: string,
  options: { wasCustom: boolean; optionIndex?: number; note?: string },
): QuestionnaireAnswer<QuestionId> {
  return {
    questionId,
    answer,
    wasCustom: options.wasCustom,
    ...(options.optionIndex === undefined ? {} : { optionIndex: options.optionIndex }),
    ...(options.note === undefined ? {} : { note: options.note }),
  };
}

type QuestionnaireKeybinding = Parameters<KeybindingsManager["getKeys"]>[0];

function keybindingHint(
  theme: Theme,
  keybindings: KeybindingsManager,
  keybinding: QuestionnaireKeybinding,
  description: string,
): string {
  return rawKeyHint(theme, formatHintKeys(keybindings.getKeys(keybinding)), description);
}

function rawKeyHint(theme: Theme, keys: string, description: string): string {
  if (!keys) return "";
  return `${theme.fg("dim", keys)}${theme.fg("muted", ` ${description}`)}`;
}

function cancelHint(theme: Theme, keybindings: KeybindingsManager): string {
  return rawKeyHint(theme, formatHintKeys([...keybindings.getKeys("tui.select.cancel"), "ctrl+c"]), "cancel");
}

function selectionNavigationKeys(keybindings: KeybindingsManager): string {
  const up = keybindings.getKeys("tui.select.up");
  const down = keybindings.getKeys("tui.select.down");
  if (up.includes("up") && down.includes("down")) {
    return formatHintKeys(["↑↓", ...up.filter((key) => key !== "up"), ...down.filter((key) => key !== "down")]);
  }
  return formatHintKeys([...up, ...down]);
}

function questionNavigationKeys(keybindings: KeybindingsManager, available: (key: string) => boolean): string {
  const conflictingKeys = new Set(
    ["tui.select.cancel", "tui.select.up", "tui.select.down", "tui.select.confirm"].flatMap((binding) =>
      keybindings.getKeys(binding as QuestionnaireKeybinding),
    ),
  );
  const keys: string[] = keybindings.getKeys("tui.input.tab").filter((key) => !conflictingKeys.has(key));
  const left = !conflictingKeys.has("left") && available("left");
  const right = !conflictingKeys.has("right") && available("right");
  if (!conflictingKeys.has("shift+tab") && available("shift+tab")) keys.push("shift+tab");
  if (left && right) keys.push("←→");
  else if (left) keys.push("←");
  else if (right) keys.push("→");
  return formatHintKeys(keys);
}

function noteShortcutAvailable(keybindings: KeybindingsManager): boolean {
  return !["tui.select.cancel", "tui.select.up", "tui.select.down", "tui.select.confirm", "tui.input.tab"].some(
    (binding) => keybindings.getKeys(binding as QuestionnaireKeybinding).includes("n"),
  );
}

function formatHintKeys(keys: readonly string[]): string {
  return [...new Set(keys)].map(formatHintKey).join("/");
}

function formatHintKey(key: string): string {
  return key
    .split("+")
    .map((part) => (process.platform === "darwin" && part.toLowerCase() === "alt" ? "option" : part))
    .join("+");
}

function inlineSummary(value: string): string {
  return value.split("\n").map(sanitizeQuestionnaireText).join(" ↵ ");
}

function labeledRaw(label: string, value: string, width: number, theme: Theme): string[] {
  const safeLabel = sanitizeQuestionnaireText(label);
  const prefix = `${safeLabel}: `;
  const safe = sanitizeQuestionnaireText(value);
  const lines = hardWrap(safe, Math.max(1, width - visibleWidth(prefix)));
  return lines.map((line, index) =>
    index === 0 ? `${theme.fg("muted", prefix)}${line}` : `${" ".repeat(visibleWidth(prefix))}${line}`,
  );
}

function wrapHintGroups(groups: readonly string[], width: number): string[] {
  const safeWidth = Math.max(1, width);
  const lines: string[] = [];
  let line = "";
  for (const group of groups) {
    if (!group) continue;
    const candidate = line ? `${line}  ${group}` : group;
    if (line && visibleWidth(candidate) > safeWidth) {
      lines.push(line);
      line = "";
    }
    if (visibleWidth(group) <= safeWidth) {
      line = line ? `${line}  ${group}` : group;
      continue;
    }
    const wrapped = hardWrap(group, safeWidth);
    lines.push(...wrapped.slice(0, -1));
    line = wrapped.at(-1) ?? "";
  }
  if (line) lines.push(line);
  return lines.length > 0 ? lines : [""];
}

function hardWrapWithIndent(value: string, width: number, indent: number): string[] {
  const safeWidth = Math.max(1, width);
  const safeIndent = Math.min(Math.max(0, indent), Math.max(0, safeWidth - 1));
  const continuationWidth = Math.max(1, safeWidth - safeIndent);
  const columns = visibleWidth(value);
  if (columns <= safeWidth) return [value];
  const output = [sliceByColumn(value, 0, safeWidth)];
  for (let column = safeWidth; column < columns; column += continuationWidth) {
    output.push(`${" ".repeat(safeIndent)}${sliceByColumn(value, column, continuationWidth)}`);
  }
  return output;
}

function hardWrap(value: string, width: number): string[] {
  const safeWidth = Math.max(1, width);
  if (!value) return [""];
  const output: string[] = [];
  for (const sourceLine of value.split("\n")) {
    const columns = visibleWidth(sourceLine);
    if (columns === 0) output.push("");
    else {
      for (let column = 0; column < columns; column += safeWidth) {
        output.push(sliceByColumn(sourceLine, column, safeWidth));
      }
    }
  }
  return output;
}

function formatLimit(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+(?!\d))/gu, ",");
}
