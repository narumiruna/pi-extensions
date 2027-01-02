import type { ExtensionContext, Theme } from "@earendil-works/pi-coding-agent";
import * as tuiCore from "@earendil-works/pi-tui";
import { type Component, type ScrollView, type TUI, type TuiMouseEvent, truncateToWidth } from "@earendil-works/pi-tui";
import { sanitizeTerminalDocument } from "@narumitw/pi-tui-kit/terminal-document";
import type { FloatingAdjustment, FloatingPlanPane, FloatingReadingPosition } from "./floating-plan-pane.js";
import {
  canOpenFullscreenPlanLayout,
  getPlanLayoutTarget,
  type MountedPlanLayout,
  mountFullscreenPlanLayout,
  type PlanPaneSide,
  type SplitPane,
} from "./fullscreen-plan-layout.js";
import { PaneMarkdown, paneRange } from "./pane-markdown.js";
import type { PanePosition } from "./pane-position.js";
import type { DraftPreview } from "./plan-draft.js";
import { DEFAULT_PLAN_PANE_WIDTH_RATIO, type PlanPanePlacement } from "./settings.js";

type PlanPaneContent = string | DraftPreview | undefined;
export type PaneDocument = { raw: string; text: string; completed: boolean };

function paneDocument(content: PlanPaneContent): PaneDocument | undefined {
  const completed = typeof content === "string";
  const raw = completed ? content : content?.kind === "draft" ? content.text : undefined;
  if (raw === undefined) return;
  const text = sanitizeTerminalDocument(raw);
  if (text.trim()) return { raw, text, completed };
}

const WIDGET_KEY = "plan-mode.pane";

interface PaneBinding {
  session: ExtensionContext["sessionManager"];
  ui: ExtensionContext["ui"];
  document: PaneDocument;
}

interface SplitBinding extends PaneBinding {
  placement: PlanPaneSide;
  widthRatio: number;
  onResize: ((ratio: number) => void) | undefined;
  widget?: PlanPaneWidget;
}

interface FloatingBinding extends PaneBinding {
  placement: "floating";
  pending?: object;
  unsupported?: boolean;
  view?: FloatingPlanPane;
}

export function createPlanPaneController() {
  let binding: SplitBinding | FloatingBinding | undefined;
  let hidden = false;
  let reading: FloatingReadingPosition = { top: 0 };
  let questions = new Set<object>();
  let planModeShortcut: string | undefined;

  function reconcileFloating(owner: FloatingBinding, adjustment?: FloatingAdjustment) {
    if (hidden || questions.size > 0) {
      closeFloating(owner);
      return;
    }
    if (owner.unsupported) return;
    if (owner.view?.disposed) closeFloating(owner);
    if (owner.pending || owner.view) return;
    const pending = {};
    owner.pending = pending;
    void import("./floating-plan-pane.js")
      .then(({ createFloatingPlanPane }) => {
        if (binding !== owner || owner.pending !== pending) return;
        owner.pending = undefined;
        owner.view = createFloatingPlanPane(
          owner.ui,
          owner.document,
          reading,
          () => planModeShortcut,
          () => {
            if (binding !== owner || owner.unsupported) return;
            owner.unsupported = true;
            try {
              owner.ui.notify(
                "Floating Plan pane is not available in this Pi version. Update Pi or choose a different Plan pane layout.",
                "warning",
              );
            } catch {
              return;
            }
          },
        );
        owner.view.open(adjustment);
      })
      .catch(() => {
        if (owner.pending === pending) owner.pending = undefined;
      });
  }

  function closeFloating(owner: FloatingBinding) {
    owner.pending = undefined;
    if (!owner.view) return;
    const view = owner.view;
    owner.view = undefined;
    reading = view.close();
  }

  function clear() {
    const previous = binding;
    binding = undefined;
    if (!previous) return;
    if (previous.placement === "floating") {
      closeFloating(previous);
      return;
    }
    previous.widget?.dispose();
    try {
      previous.ui.setWidget(WIDGET_KEY, undefined);
    } catch {
      return;
    }
  }

  function toggleFloating(owner: FloatingBinding) {
    hidden = !hidden;
    reconcileFloating(owner);
    reading.top = 0;
  }

  return {
    reset() {
      clear();
      hidden = false;
      reading = { top: 0 };
      questions = new Set();
    },
    pauseForQuestion() {
      const activeQuestions = questions;
      const token = {};
      activeQuestions.add(token);
      if (binding?.placement === "floating") reconcileFloating(binding);
      return () => {
        if (questions !== activeQuestions || !activeQuestions.delete(token)) return;
        if (binding?.placement === "floating") reconcileFloating(binding);
      };
    },
    toggle(session: ExtensionContext["sessionManager"]) {
      if (binding?.session !== session) return;
      if (binding.placement === "floating") {
        if (!binding.unsupported && questions.size === 0) toggleFloating(binding);
      } else if (binding.widget?.setHidden(!hidden)) hidden = !hidden;
    },
    handleInput(session: ExtensionContext["sessionManager"], data: string, canToggle: boolean) {
      if (binding?.session !== session || binding.placement !== "floating") return false;
      const owner = binding;
      return (
        owner.view?.handleInput(
          data,
          canToggle,
          () => toggleFloating(owner),
          (adjustment) => {
            if (binding !== owner) return;
            closeFloating(owner);
            reconcileFloating(owner, adjustment);
          },
        ) === true
      );
    },
    setPlanModeShortcut(shortcut: string | undefined) {
      planModeShortcut = shortcut;
    },
    showsCompletedPlan(session: ExtensionContext["sessionManager"], plan: string) {
      if (binding?.session !== session || hidden) return false;
      return binding.placement === "floating"
        ? binding.view?.showsCompletedPlan(plan) === true
        : binding.widget?.showsCompletedPlan(plan) === true;
    },
    update(
      ctx: ExtensionContext,
      placement: PlanPanePlacement,
      plan: PlanPaneContent,
      widthRatio = DEFAULT_PLAN_PANE_WIDTH_RATIO,
      onResize?: (ratio: number) => void,
    ) {
      if (ctx.mode !== "tui" || !ctx.hasUI || placement === "off") {
        clear();
        return;
      }
      const document = paneDocument(plan);
      if (!document) {
        clear();
        return;
      }
      if (placement === "floating") {
        if (binding?.session === ctx.sessionManager && binding.ui === ctx.ui && binding.placement === "floating") {
          binding.document = document;
          binding.view?.setDocument(document);
          reconcileFloating(binding);
          return;
        }
        clear();
        binding = { session: ctx.sessionManager, ui: ctx.ui, placement, document };
        reconcileFloating(binding);
        return;
      }
      if (typeof tuiCore.ScrollView !== "function") {
        clear();
        return;
      }
      if (
        binding?.session === ctx.sessionManager &&
        binding.ui === ctx.ui &&
        binding.placement === placement &&
        !binding.widget?.disposed
      ) {
        binding.document = document;
        binding.widthRatio = widthRatio;
        binding.onResize = onResize;
        binding.widget?.setDocument(document);
        binding.widget?.setWidthRatio(widthRatio);
        return;
      }
      clear();
      const owner: SplitBinding = {
        session: ctx.sessionManager,
        ui: ctx.ui,
        placement,
        document,
        widthRatio,
        onResize,
      };
      binding = owner;
      try {
        ctx.ui.setWidget(WIDGET_KEY, (tui, theme) => {
          if (binding !== owner) return { render: () => [], invalidate() {} };
          owner.widget?.dispose();
          owner.widget = new PlanPaneWidget(
            tui,
            theme,
            owner.placement,
            owner.document,
            hidden,
            owner.widthRatio,
            (ratio) => {
              if (binding === owner) owner.onResize?.(ratio);
            },
          );
          return owner.widget;
        });
      } catch {
        clear();
      }
    },
  };
}

class PlanPaneWidget implements Component {
  disposed = false;
  private readonly body: PlanPaneBody;
  private readonly scroll: ScrollView;
  private readonly attempted = new WeakSet<readonly Component[]>();
  private pending: readonly Component[] | undefined;
  private layout: MountedPlanLayout | undefined;
  private position: PanePosition | undefined;

  constructor(
    private readonly tui: TUI,
    private readonly theme: Theme,
    private readonly side: PlanPaneSide,
    private document: PaneDocument,
    private hidden: boolean,
    private widthRatio: number,
    private readonly onResize: (ratio: number) => void,
  ) {
    this.body = new PlanPaneBody(theme, document);
    this.scroll = createPaneScrollView(tui, (top) => this.restorePosition(top), this.body, {
      overscroll: "contain",
      scrollbar: "always",
      scrollbarTrackStyle: (text) => theme.fg("scrollbarTrack", text),
      scrollbarThumbStyle: (text) => theme.fg("scrollbarThumb", text),
    });
    this.observeRenderer();
  }

  render(): string[] {
    this.observeRenderer();
    return [];
  }

  invalidate(): void {
    this.scroll.invalidate();
  }

  setDocument(document: PaneDocument) {
    if (this.disposed || (document.raw === this.document.raw && document.completed === this.document.completed)) return;
    if (
      !document.completed &&
      !this.document.completed &&
      this.layout?.isVisible() &&
      typeof this.scroll.scrollTo === "function" &&
      this.scroll.viewportHeight > 0
    ) {
      this.position ??= this.body.markdown.positionAt(
        this.scroll.scrollTop - SPLIT_TITLE_ROWS,
        this.scroll.viewportHeight,
      );
    } else {
      this.position = undefined;
      this.scroll.scrollToStart();
    }
    this.document = document;
    this.body.setDocument(document);
    if (this.tui?.mode === "fullscreen") this.tui.requestRender();
  }

  private restorePosition(previousTop: number) {
    const position = this.position;
    this.position = undefined;
    if (!position || previousTop !== position.top + SPLIT_TITLE_ROWS || !this.layout?.isVisible()) return;
    const row = this.body.markdown.rowOf(position);
    if (row !== undefined) this.scroll.scrollTo(row + SPLIT_TITLE_ROWS);
  }

  setWidthRatio(ratio: number) {
    this.widthRatio = ratio;
    this.layout?.setWidthRatio(ratio);
  }

  setHidden(hidden: boolean): boolean {
    if (this.disposed || !this.tui || hidden === this.hidden) return false;
    if (hidden) {
      if (!this.layout?.isVisible()) return false;
      this.hidden = true;
      this.pending = undefined;
      this.unmount();
      this.scroll.scrollToStart();
      return true;
    }
    if (!canOpenFullscreenPlanLayout(this.tui)) return false;
    const renderer = this.tui.children;
    this.mount(renderer);
    if (!this.layout?.isVisible()) {
      this.unmount();
      return false;
    }
    this.hidden = false;
    return true;
  }

  showsCompletedPlan(plan: string) {
    return (
      !this.disposed &&
      !this.hidden &&
      this.document.completed &&
      this.document.raw === plan &&
      this.layout?.isVisible() === true
    );
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.pending = undefined;
    this.unmount();
  }

  private observeRenderer() {
    if (this.disposed || this.hidden || !this.tui || this.tui.mode !== "fullscreen") return;
    const renderer = this.tui.children;
    if (this.pending === renderer || this.attempted.has(renderer) || !getPlanLayoutTarget(this.tui, renderer)) return;
    this.pending = renderer;
    queueMicrotask(() => {
      if (this.disposed || this.hidden || this.pending !== renderer) return;
      this.pending = undefined;
      if (this.tui.mode !== "fullscreen" || this.tui.children !== renderer) return;
      this.mount(renderer);
    });
  }

  private mount(renderer: readonly Component[]) {
    this.unmount();
    try {
      const target = getPlanLayoutTarget(this.tui, renderer);
      if (!target) return;
      this.attempted.add(renderer);
      this.layout = mountFullscreenPlanLayout(
        target,
        this.side,
        createSplitPane(this.scroll, this.body, this.theme),
        this.theme,
        this.widthRatio,
        this.onResize,
      );
    } catch {
      return;
    }
  }

  private unmount() {
    this.position = undefined;
    const layout = this.layout;
    this.layout = undefined;
    try {
      layout?.restore();
    } catch {
      return;
    }
  }
}

function createPaneScrollView(
  tui: TUI,
  afterLayout: (previousTop: number) => void,
  ...args: ConstructorParameters<typeof tuiCore.ScrollView>
): ScrollView {
  const requestPaneAndFooterRender = () => tui.requestRender();
  const scroll = new (class extends tuiCore.ScrollView {
    override updateLayout(contentHeight: number, viewportHeight: number) {
      const previousTop = this.scrollTop;
      super.updateLayout(contentHeight, viewportHeight, requestPaneAndFooterRender);
      afterLayout(previousTop);
    }
  })(...args);
  scroll.handleMouse = (event: TuiMouseEvent) => {
    if (event.type !== "wheel") return;
    scroll.scrollBy(event.wheelDelta ?? 0);
    return {
      handled: true,
      render: false,
      target: {
        component: scroll,
        originX: event.screenX - event.x,
        originY: event.screenY - event.y,
        width: event.width,
        height: event.height,
      },
    };
  };
  return scroll;
}

const SPLIT_TITLE_ROWS = 2;

function createSplitPane(scroll: ScrollView, body: PlanPaneBody, theme: Theme): SplitPane {
  if (
    typeof tuiCore.VStack !== "function" ||
    typeof scroll.setScrollbar !== "function" ||
    !("viewportHeight" in scroll)
  )
    return { component: scroll };

  let total = 0;
  const footer: Component = {
    render(width) {
      const range = paneRange(scroll.scrollTop - SPLIT_TITLE_ROWS, scroll.viewportHeight, total, width);
      return [theme.fg("muted", range.padStart(width))];
    },
    invalidate() {},
    handleMouse(event) {
      if (event.type !== "wheel") return;
      scroll.scrollBy(event.wheelDelta ?? 0);
      return { handled: true, render: false };
    },
  };
  return {
    component: new tuiCore.VStack([
      { component: scroll, basis: 0, grow: 1, minSize: 1 },
      { component: footer, basis: 1, shrink: 0, visible: () => scroll.scrollbar === "always" },
    ]),
    prepare(width, height) {
      const layout = body.markdown.measure(width, height - SPLIT_TITLE_ROWS);
      total = layout.lines.length;
      scroll.setScrollbar(layout.overflow ? "always" : "hidden");
    },
  };
}

class PlanPaneBody implements Component {
  private content: PaneMarkdown | undefined;
  private width: number | undefined;
  private lines: string[] = [];

  constructor(
    private readonly theme: Theme,
    private document: PaneDocument,
  ) {}

  setDocument(document: PaneDocument) {
    this.document = document;
    this.invalidate();
  }

  invalidate() {
    this.content = undefined;
    this.width = undefined;
    this.lines = [];
  }

  get markdown() {
    this.content ??= new PaneMarkdown(this.document.text);
    return this.content;
  }

  render(width: number): readonly string[] {
    if (width < 1) return [];
    if (this.width === width) return this.lines;
    const title = this.theme.bold(this.theme.fg("accent", this.document.completed ? "Plan · Ready" : "Plan draft"));
    this.width = width;
    this.lines = [title, "", ...this.markdown.render(width)].map((line) => truncateToWidth(line, width));
    return this.lines;
  }
}
