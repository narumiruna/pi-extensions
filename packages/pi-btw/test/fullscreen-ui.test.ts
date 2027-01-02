import assert from "node:assert/strict";
import { stripVTControlCharacters } from "node:util";
import { initTheme } from "@earendil-works/pi-coding-agent";
import {
  type Component,
  Container,
  type Focusable,
  getKeybindings,
  isKittyProtocolActive,
  KeybindingsManager,
  ScrollView,
  setKeybindings,
  setKittyProtocolActive,
  type TUI,
  TUI_KEYBINDINGS,
  TuiAltScreen,
  TuiMainScreen,
  VStack,
} from "@earendil-works/pi-tui";
import { FullscreenTerminal } from "@narumitw/pi-tui-kit/testing";
import { test, vi } from "vitest";
import { createMockPi } from "../../../test/support.js";
import btw from "../src/btw.js";
import { type BtwFullscreenTuiFactory, runBtwFullscreen } from "../src/fullscreen-ui.js";
import { BtwAnsweringView, BtwTranscriptPager, type TranscriptPagerAction } from "../src/transcript-pager.js";

// Keep these tests together because selection, input priority, and cleanup share stateful harnesses.
interface FakeComponent extends Component {
  dispose(): void;
}

const BTW_TEST_KEYBINDINGS = {
  ...TUI_KEYBINDINGS,
  "app.editor.external": { defaultKeys: "ctrl+g", description: "Open external editor" },
  "app.thinking.cycle": { defaultKeys: "shift+tab", description: "Cycle thinking" },
  "app.message.copy": {
    defaultKeys: "ctrl+y",
    description: "Copy the active fullscreen selection",
  },
} as const;

type BtwTestCopyBinding = "ctrl+c" | "ctrl+x" | "ctrl+y" | "pageUp" | "x";

function createBtwTestKeybindings(copyBinding: BtwTestCopyBinding = "ctrl+y"): KeybindingsManager {
  return new KeybindingsManager(BTW_TEST_KEYBINDINGS, {
    "app.message.copy": copyBinding,
  });
}

function inputForCopyBinding(keybindings: KeybindingsManager): string {
  const [binding] = keybindings.getKeys("app.message.copy");
  assert.ok(binding);
  if (binding === "pageUp") return "\u001b[5~";
  if (binding.length === 1) return binding;
  assert.match(binding, /^ctrl\+[a-z]$/u);
  return String.fromCharCode(binding.charCodeAt("ctrl+".length) & 31);
}

function createHarness(
  options: {
    keybindings?: KeybindingsManager;
    fullscreenStopError?: Error;
    hardCancelRemoveError?: unknown;
    drainInput?(): Promise<void>;
    layoutMountError?: Error;
    focusError?: Error;
    renderError?: Error;
    parentOverlayHideError?: Error;
    parentStartError?: Error;
    signal?: AbortSignal;
    signalError?: Error;
    parentMode?: "regular" | "fullscreen";
    parentLayout?: unknown;
    viewportResetError?: Error;
  } = {},
) {
  const events: string[] = [];
  let outerComponent: FakeComponent | undefined;
  let outerDone: ((value: unknown) => void) | undefined;
  let editorText = "main draft";
  const parent = {
    mode: options.parentMode ?? "regular",
    layoutRoot: options.parentLayout,
    terminal: { rows: 24, columns: 80, drainInput: options.drainInput },
    getShowHardwareCursor: () => false,
    stop: (options?: { preserveScreen?: boolean }) => {
      events.push(`parent.stop:${String(options?.preserveScreen)}`);
    },
    start: () => {
      events.push("parent.start");
      if (options.parentStartError) throw options.parentStartError;
    },
    renderNow: (force?: boolean) => events.push(`parent.renderNow:${String(force)}`),
    requestRender: (force?: boolean) => events.push(`parent.render:${String(force)}`),
  } as unknown as TUI;
  let active: Component | undefined;
  let fullscreenInputListener: ((data: string) => unknown) | undefined;
  const fullscreen = {
    mode: "fullscreen",
    terminal: parent.terminal,
    children: [] as Component[],
    clear() {
      events.push("fullscreen.clear");
      active = undefined;
    },
    addChild(component: Component) {
      events.push("fullscreen.add");
      active = component;
    },
    removeChild(component: Component) {
      events.push("fullscreen.remove");
      if (active === component) active = undefined;
    },
    setLayoutRoot(component: Component | undefined) {
      events.push(component ? "fullscreen.layout" : "fullscreen.layout.clear");
      active = component;
      if (component && options.layoutMountError) throw options.layoutMountError;
    },
    setViewportTarget(target: ScrollView | undefined) {
      if (!target && options.viewportResetError) throw options.viewportResetError;
    },
    setFocus(component: Component | null) {
      events.push(component ? "fullscreen.focus" : "fullscreen.unfocus");
      if (component && options.focusError) throw options.focusError;
    },
    start() {
      events.push("fullscreen.start");
    },
    stop(stopOptions?: { preserveScreen?: boolean }) {
      events.push(`fullscreen.stop:${String(stopOptions?.preserveScreen)}`);
      if (options.fullscreenStopError) throw options.fullscreenStopError;
    },
    renderNow() {
      events.push("fullscreen.renderNow");
      if (options.renderError) throw options.renderError;
    },
    requestRender() {
      events.push("fullscreen.render");
    },
    addInputListener(listener: (data: string) => unknown) {
      fullscreenInputListener = listener;
      return () => {
        if (fullscreenInputListener === listener) fullscreenInputListener = undefined;
        if ("hardCancelRemoveError" in options) throw options.hardCancelRemoveError;
      };
    },
    showOverlay() {
      throw new Error("overlay was not expected");
    },
    flash(message: string) {
      events.push(`fullscreen.flash:${message}`);
    },
  } as unknown as ReturnType<BtwFullscreenTuiFactory>;
  const createTui: BtwFullscreenTuiFactory = () => fullscreen;
  const notifications: string[] = [];
  const ctx = {
    get signal() {
      if (options.signalError) throw options.signalError;
      return options.signal;
    },
    ui: {
      custom: async (
        factory: (...args: never[]) => FakeComponent,
        customOptions?: {
          onHandle?: (handle: { setHidden(hidden: boolean): void }) => void;
        },
      ) => {
        const savedEditorText = editorText;
        const result = new Promise<unknown>((resolve) => {
          outerDone = resolve;
        });
        outerComponent = factory(
          parent as never,
          {
            fg: (_color: string, text: string) => text,
            bold: (text: string) => text,
          } as never,
          (options.keybindings ?? createBtwTestKeybindings()) as never,
          ((value: unknown) => outerDone?.(value)) as never,
        );
        customOptions?.onHandle?.({
          setHidden() {
            if (options.parentOverlayHideError) throw options.parentOverlayHideError;
          },
        });
        const value = await result;
        editorText = savedEditorText;
        return value;
      },
      notify(message: string) {
        notifications.push(message);
      },
      getEditorText: () => editorText,
      setEditorText: (value: string) => {
        editorText = value;
      },
    },
  } as never;
  return {
    ctx,
    createTui,
    events,
    notifications,
    get outerComponent() {
      return outerComponent;
    },
    get editorText() {
      return editorText;
    },
    input(data: string) {
      assert.ok(fullscreenInputListener);
      fullscreenInputListener(data);
    },
  };
}

test("a pending input drain allows shortcut preparation but delays the opening hint", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const draining = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const keys = createBtwTestKeybindings();
  const getKeys = vi.spyOn(keys, "getKeys");
  const harness = createHarness({
    keybindings: keys,
    drainInput: () => {
      draining.resolve();
      return release.promise;
    },
  });
  const running = runBtwFullscreen(
    harness.ctx,
    async () => "done",
    { layout: "right-pane" },
    { createTui: harness.createTui },
  );
  try {
    await draining.promise;
    assert.ok(getKeys.mock.calls.some(([id]) => id === "app.thinking.cycle"));
    vi.advanceTimersByTime(149);
    assert.deepEqual(harness.outerComponent?.render(80), []);
    assert.deepEqual(harness.events, []);
    vi.advanceTimersByTime(1);
    assert.deepEqual(harness.events, ["parent.render:undefined"]);
    assert.deepEqual(harness.outerComponent?.render(80), ["Opening btw side thread…"]);
  } finally {
    release.resolve();
    await running;
  }
  assert.deepEqual(harness.outerComponent?.render(80), []);
});

test("a fast handoff cancels the opening hint while the side thread stays open", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const mounted = Promise.withResolvers<void>();
  const close = Promise.withResolvers<void>();
  const harness = createHarness();
  const running = runBtwFullscreen(
    harness.ctx,
    async () => {
      mounted.resolve();
      await close.promise;
    },
    { layout: "right-pane" },
    { createTui: harness.createTui },
  );
  try {
    await mounted.promise;
    vi.advanceTimersByTime(300);
    assert.deepEqual(harness.outerComponent?.render(80), []);
    assert.ok(!harness.events.includes("parent.render:undefined"));
  } finally {
    close.resolve();
    await running;
  }
});

for (const layout of ["left-pane", "right-pane"] as const) {
  test(`${layout} signals readiness once after the first focused frame, not after later root changes`, async () => {
    const harness = createHarness();
    const close: Array<(value: string) => void> = [];
    let ready = 0;
    let readyEvents: string[] = [];
    const running = runBtwFullscreen(
      harness.ctx,
      async (ctx) => {
        for (let view = 0; view < 2; view += 1) {
          await ctx.ui.custom<string>((_tui, _theme, _keys, done) => {
            close.push(done);
            return { render: () => ["side"], invalidate() {} };
          });
        }
        return "closed";
      },
      {
        layout,
        onSplitReady: () => {
          ready += 1;
          readyEvents = harness.events.slice(-3);
        },
      },
      { createTui: harness.createTui },
    );
    await waitForCondition(
      () => harness.events.filter((event) => event === "fullscreen.layout").length === 1,
      "first split did not mount",
    );
    await flushAsyncWork();
    const readyWithFirstRoot = ready;
    close[0]?.("next");
    await waitForCondition(
      () => harness.events.filter((event) => event === "fullscreen.layout").length === 2,
      "second split root did not mount",
    );
    close[1]?.("closed");
    assert.equal(await running, "closed");
    assert.equal(readyWithFirstRoot, 1);
    assert.equal(ready, 1);
    assert.deepEqual(readyEvents, ["fullscreen.layout", "fullscreen.focus", "fullscreen.renderNow"]);
    assert.equal(harness.events.filter((event) => event === "fullscreen.renderNow").length, 1);
  });
}

test("a fullscreen-only root never signals split readiness", async () => {
  const harness = createHarness();
  let close: (() => void) | undefined;
  let ready = false;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom((_tui, _theme, _keys, done) => {
        close = () => done("closed");
        return { render: () => ["side"], invalidate() {} };
      }),
    {
      onSplitReady: () => {
        ready = true;
      },
    },
    { createTui: harness.createTui },
  );
  await waitForCondition(() => harness.events.includes("fullscreen.focus"), "fullscreen root did not mount");
  close?.();
  await running;
  assert.equal(ready, false);
  assert.equal(harness.events.includes("fullscreen.renderNow"), true);
});

for (const stage of ["layout", "focus", "render"] as const) {
  test(`failed split ${stage} cannot signal readiness`, async () => {
    const failure = new Error(`${stage} failed`);
    const harness = createHarness({
      layoutMountError: stage === "layout" ? failure : undefined,
      focusError: stage === "focus" ? failure : undefined,
      renderError: stage === "render" ? failure : undefined,
    });
    let ready = false;
    let disposed = 0;
    const running = runBtwFullscreen(
      harness.ctx,
      (ctx) =>
        ctx.ui.custom(() => ({
          render: () => ["side"],
          invalidate() {},
          dispose() {
            disposed += 1;
          },
        })),
      {
        layout: "right-pane",
        onSplitReady: () => {
          ready = true;
        },
      },
      { createTui: harness.createTui },
    );
    await assert.rejects(running, (error) => error === failure);
    assert.equal(ready, false);
    assert.equal(disposed, 1);
    assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
  });
}

for (const outcome of ["disposed", "completed"] as const) {
  test(`a ${outcome} split factory cannot signal late readiness`, async () => {
    const harness = createHarness();
    let releaseFactory: ((component: FakeComponent) => void) | undefined;
    let ready = false;
    let disposed = 0;
    const running = runBtwFullscreen(
      harness.ctx,
      (ctx) =>
        ctx.ui.custom((_tui, _theme, _keys, done) => {
          if (outcome === "completed") done("closed");
          return new Promise<FakeComponent>((resolve) => {
            releaseFactory = resolve;
          });
        }),
      {
        layout: "left-pane",
        onSplitReady: () => {
          ready = true;
        },
      },
      { createTui: harness.createTui },
    );
    await waitForCondition(() => releaseFactory !== undefined, "split factory did not start");
    if (outcome === "disposed") {
      harness.outerComponent?.dispose();
      await assert.rejects(running, /dedicated pi-btw UI was disposed/iu);
    } else {
      assert.equal(await running, "closed");
    }
    releaseFactory?.({
      render: () => ["late"],
      invalidate() {},
      dispose() {
        disposed += 1;
      },
    });
    await flushAsyncWork();
    assert.equal(ready, false);
    assert.equal(disposed, 1);
    assert.equal(harness.events.includes("fullscreen.layout"), false);
  });
}

test("shortcut warnings follow negotiated mode, deduplicate, and stop at disposal", async () => {
  const initialMode = isKittyProtocolActive();
  setKittyProtocolActive(false);
  const harness = createHarness({
    keybindings: new KeybindingsManager(BTW_TEST_KEYBINDINGS, {
      "tui.editor.cursorWordLeft": "alt+left",
    }),
  });
  let finish!: (value: string) => void;
  const running = runBtwFullscreen(
    harness.ctx,
    () =>
      new Promise<string>((resolve) => {
        finish = resolve;
      }),
    { keybindings: { exit: "alt+b" } },
    { createTui: harness.createTui },
  );
  try {
    await waitForCondition(() => finish !== undefined, "side flow did not start before shortcut input");
    assert.deepEqual(harness.notifications, []);
    setKittyProtocolActive(true);
    harness.input("x");
    assert.deepEqual(harness.notifications, []);
    setKittyProtocolActive(false);
    harness.input("x");
    assert.equal(harness.notifications.length, 1);
    assert.match(harness.notifications[0] ?? "", /exit: configured shortcut/);
    harness.input("x");
    assert.equal(harness.notifications.length, 1);
    setKittyProtocolActive(true);
    harness.input("x");
    setKittyProtocolActive(false);
    harness.input("x");
    assert.equal(harness.notifications.length, 2);
    finish("done");
    assert.equal(await running, "done");
    assert.throws(() => harness.input("x"));
  } finally {
    finish?.("done");
    await running;
    setKittyProtocolActive(initialMode);
  }
});

function immediateComponent(done: (value: string) => void, events: string[]): FakeComponent {
  done("side result");
  return {
    render: () => ["side"],
    invalidate() {},
    dispose() {
      events.push("component.dispose");
    },
  };
}

async function flushAsyncWork(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

async function waitForCondition(condition: () => boolean, message: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 1));
  }
  assert.fail(message);
}

class InputHandoffTerminal extends FullscreenTerminal {
  override rows = 12;
  readonly lifecycle: Array<"start" | "stop"> = [];
  readonly lifecycleDuringInput: Array<"start" | "stop"> = [];
  readonly outputDuringInput: string[] = [];
  private nextStopError: Error | undefined;
  private pendingDrain: Promise<void> | undefined;
  private resolvePendingDrain: (() => void) | undefined;
  private rejectPendingDrain: ((error: Error) => void) | undefined;
  drainCallCount = 0;

  override start(onInput: (data: string) => void): void {
    this.recordLifecycle("start");
    super.start(onInput, () => {});
  }

  override stop(): void {
    this.recordLifecycle("stop");
    super.stop();
    const error = this.nextStopError;
    this.nextStopError = undefined;
    if (error) throw error;
  }

  failNextStop(error: Error): void {
    this.nextStopError = error;
  }

  deferDrain(): void {
    this.pendingDrain = new Promise<void>((resolve, reject) => {
      this.resolvePendingDrain = resolve;
      this.rejectPendingDrain = reject;
    });
  }

  resolveDrain(): void {
    this.resolvePendingDrain?.();
    this.resolvePendingDrain = undefined;
    this.rejectPendingDrain = undefined;
  }

  rejectDrain(error: Error): void {
    this.rejectPendingDrain?.(error);
    this.resolvePendingDrain = undefined;
    this.rejectPendingDrain = undefined;
  }

  send(data: string): void {
    this.input(data);
  }

  private recordLifecycle(event: "start" | "stop"): void {
    this.lifecycle.push(event);
    if (this.inputDepth > 0) this.lifecycleDuringInput.push(event);
  }

  override drain = async (): Promise<void> => {
    await this.pendingDrain;
  };

  override async drainInput(): Promise<void> {
    this.drainCallCount += 1;
    await super.drainInput();
  }

  override write(data: string): void {
    super.write(data);
    if (this.inputDepth > 0) this.outputDuringInput.push(data);
  }
}

class MainInput implements Component, Focusable {
  focused = false;
  text = "";
  readonly inputs: string[] = [];

  render(): string[] {
    return [this.text];
  }

  handleInput(data: string): void {
    this.inputs.push(data);
    if (data.charCodeAt(0) >= 32) this.text += data;
  }

  invalidate(): void {}
}

class SideInput implements Component, Focusable {
  focused = false;
  readonly inputs: string[] = [];
  readonly widths: number[] = [];

  render(width: number): string[] {
    this.widths.push(width);
    return Array.from({ length: 12 }, () => "side thread");
  }

  handleInput(data: string): void {
    this.inputs.push(data);
  }

  invalidate(): void {}
}

class ScrollableSideInput implements Component, Focusable {
  focused = false;
  readonly scrollView = new ScrollView(
    {
      render: () =>
        Array.from({ length: 80 }, (_, index) => (index === 4 ? "SIDE NEEDLE" : `side history ${index + 1}`)),
      invalidate() {},
    },
    { follow: "end", primary: true },
  );

  getFullscreenLayout(): Component {
    return this.scrollView;
  }

  getPrimaryScrollView(): ScrollView {
    return this.scrollView;
  }

  render(width: number): ReturnType<Component["render"]> {
    return this.scrollView.render(width);
  }

  handleInput(): void {}

  invalidate(): void {
    this.scrollView.invalidate();
  }
}

function createInputHandoffHarness(
  keybindings = createBtwTestKeybindings(),
  options: {
    editorText?: string;
    fullscreenParent?: boolean;
    createReference?: (getRenderer: () => TUI) => TUI;
  } = {},
) {
  const terminal = new InputHandoffTerminal();
  const parent = options.fullscreenParent ? new TuiAltScreen(terminal, false) : new TuiMainScreen(terminal, false);
  const reference = options.createReference?.(() => parent) ?? parent;
  const editorContainer = new Container();
  const mainInput = new MainInput();
  mainInput.text = options.editorText ?? "";
  editorContainer.addChild(mainInput);
  parent.addChild(editorContainer);
  let mainScrollView: ScrollView | undefined;
  if (options.fullscreenParent) {
    mainScrollView = new ScrollView(
      {
        render: () =>
          Array.from({ length: 80 }, (_, index) => {
            if (index === 4) return "\u001b]133;A\u0007MAIN NEEDLE";
            if (index === 60) return "\u001b]133;A\u0007MAIN PROMPT";
            return `history ${index + 1}`;
          }),
        invalidate() {},
      },
      { follow: "end", primary: true },
    );
    (parent as TuiAltScreen).setLayoutRoot(
      new VStack([
        { component: mainScrollView, basis: 0, grow: 1, shrink: 1, minSize: 1 },
        { component: editorContainer, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
      ]),
    );
  }
  parent.setFocus(mainInput);
  parent.start();
  if (options.fullscreenParent) parent.renderNow(true);

  const notifications: string[] = [];
  let outerComponent: (Component & { dispose?(): void }) | undefined;
  const ctx = {
    sessionManager: {
      getBranch: () => [
        {
          type: "message",
          message: { role: "user", content: "main thread context" },
        },
      ],
    },
    ui: {
      custom: <Value>(
        factory: (
          tui: TUI,
          theme: unknown,
          keybindings: unknown,
          done: (value: Value) => void,
        ) => Component & { dispose?(): void },
        options?: {
          overlay?: boolean;
          onHandle?: (handle: ReturnType<TUI["showOverlay"]>) => void;
        },
      ) =>
        new Promise<Value>((resolve) => {
          assert.equal(options?.overlay, true);
          let component: (Component & { dispose?(): void }) | undefined;
          let closed = false;
          const done = (value: Value) => {
            if (closed) return;
            closed = true;
            overlay.hide();
            component?.dispose?.();
            resolve(value);
          };
          component = factory(
            reference,
            {
              fg: (_color: string, text: string) => text,
              bg: (_color: string, text: string) => text,
              underline: (text: string) => text,
              inverse: (text: string) => text,
              bold: (text: string) => text,
            },
            keybindings,
            done,
          );
          outerComponent = component;
          const overlay = parent.showOverlay(component);
          options.onHandle?.(overlay);
        }),
      getEditorText: () => mainInput.text,
      setEditorText: (value: string) => {
        mainInput.text = value;
      },
      notify(message: string) {
        notifications.push(message);
      },
    },
  } as never;
  return {
    ctx,
    mainInput,
    replaceEditor(component: Component, focus = component) {
      editorContainer.clear();
      editorContainer.addChild(component);
      parent.setFocus(focus);
    },
    mainScrollView,
    notifications,
    parent,
    reference,
    terminal,
    get outerComponent() {
      return outerComponent;
    },
  };
}

const EXTERNAL = "\x07";
const SWITCH = "\x1b[17~";

function editorMethods(renderer: TUI) {
  return (["start", "stop", "requestRender"] as const).map((key) => [
    renderer[key],
    Object.getOwnPropertyDescriptor(renderer, key),
  ]);
}

async function editorSplit(layout: "left-pane" | "right-pane", fullscreenParent: boolean, copyOnSelect = true) {
  const { createInteractiveTuiReference } = await import(
    new URL("./modes/interactive/tui-renderer.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href
  );
  const keys = createBtwTestKeybindings();
  const harness = createInputHandoffHarness(keys, { fullscreenParent, createReference: createInteractiveTuiReference });
  const { mainInput, parent, reference, terminal } = harness;
  terminal.columns = 120;
  const side = new MainInput();
  const sent: string[] = [];
  const edits: string[] = [];
  let result = Promise.withResolvers<string | undefined>();
  // Pi's action returns void; only its async finally signals the end of the edit.
  async function edit() {
    edits.push(mainInput.text);
    reference.stop();
    try {
      const saved = await result.promise;
      if (saved !== undefined) mainInput.text = saved;
    } finally {
      reference.start();
      reference.requestRender(true);
    }
  }
  const input = mainInput.handleInput.bind(mainInput);
  mainInput.handleInput = (data) => {
    if (keys.matches(data, "app.editor.external")) void edit();
    else if (data === "\r") {
      sent.push(mainInput.text);
      mainInput.text = "";
    } else input(data);
  };
  let child!: TUI;
  let close!: () => void;
  let replacement: Component | undefined;
  let live = true;
  const ready = Promise.withResolvers<void>();
  const running = runBtwFullscreen(
    harness.ctx,
    async (ctx) => {
      const show = (view: Component) =>
        ctx.ui.custom<void>((tui, _theme, _keys, done) => {
          child = tui;
          close = done;
          return view;
        });
      await show(side);
      if (replacement) await show(replacement);
    },
    {
      layout,
      copyOnSelect,
      keybindings: { switchPane: "f6" },
      canRestoreParent: () => live,
      onSplitReady: ready.resolve,
    },
  );
  await Promise.race([ready.promise, running]);
  terminal.send("side draft");
  terminal.send(SWITCH);
  assert.equal(mainInput.focused, true);
  return {
    ...harness,
    keys,
    child,
    side,
    sent,
    edits,
    running,
    close,
    finishAnswer(composer: Component) {
      replacement = composer;
      close();
    },
    quit: () => {
      live = false;
      harness.outerComponent?.dispose?.();
    },
    async exit(saved?: string) {
      result.resolve(saved);
      await flushAsyncWork();
      result = Promise.withResolvers();
    },
    async cleanup() {
      terminal.resolveDrain();
      result.resolve(undefined);
      close();
      await running.catch(() => {});
      parent.stop();
    },
  };
}

test.each([
  ["left-pane", false],
  ["right-pane", false],
  ["left-pane", true],
  ["right-pane", true],
] as const)("external editor returns Main input and a fresh %s frame (fullscreen: %s)", async (layout, fullscreen) => {
  const h = await editorSplit(layout, fullscreen);
  const { mainInput, terminal, parent } = h;
  const methods = editorMethods(parent);
  try {
    terminal.send("control");
    terminal.send("\r");
    assert.deepEqual(h.sent, ["control"]);
    terminal.send("first");
    for (const saved of ["saved", "saved", undefined]) {
      terminal.send(EXTERNAL);
      // Pi dispatches all keys from the same stdin read before the drain starts.
      for (const key of ":q!\r") terminal.send(key);
      assert.deepEqual(h.sent, ["control"]);
      await flushAsyncWork();
      assert.equal(terminal.onInput, undefined);
      terminal.writes.length = 0;
      h.child.requestRender(true);
      await flushAsyncWork();
      assert.deepEqual(terminal.writes, []);
      await h.exit(saved);
      const frame = stripVTControlCharacters(terminal.writes.join(""));
      assert.match(frame, /side draft/);
      assert.match(frame, /│/);
      assert.match(frame, /saved/);
      assert.deepEqual(editorMethods(parent), methods);
      assert.equal(mainInput.focused, true);
    }
    assert.deepEqual(h.edits, ["first", "saved", "saved"]);
    terminal.send("x");
    assert.equal(mainInput.text, "savedx");
    assert.deepEqual(h.sent, ["control"]);
    terminal.send("\r");
    assert.deepEqual(h.sent, ["control", "savedx"]);
    terminal.send(SWITCH);
    terminal.send("!");
    assert.equal(h.side.text, "side draft!");
    assert.deepEqual(terminal.lifecycleDuringInput, []);
    terminal.writes.length = 0;
    h.close();
    await h.running;
    if (!fullscreen) assert.ok(terminal.writes.join("").includes("\x1b[2J\x1b[H\x1b[3J"));
    terminal.send("y");
    assert.equal(mainInput.text, "y");
  } finally {
    await h.cleanup();
  }
});

test.each(["during", "after", "narrow"])("side answer finishes around an external editor return: %s", async (when) => {
  const h = await editorSplit("right-pane", true);
  const { terminal } = h;
  let label: string | undefined;
  const composer = Object.assign(new SideInput(), {
    setWorkspaceFocus(pane: string) {
      label = pane;
    },
  });
  try {
    terminal.send("MAIN_DRAFT");
    terminal.send(EXTERNAL);
    await flushAsyncWork();
    assert.deepEqual(h.edits, ["MAIN_DRAFT"]);
    if (when === "after") await h.exit();
    if (when === "narrow") terminal.columns = 60;
    h.finishAnswer(composer);
    await flushAsyncWork();
    if (when !== "after") await h.exit();
    if (when === "narrow") {
      assert.equal(label, "side");
      assert.equal(composer.focused, true);
      return;
    }
    assert.equal(label, "main");
    assert.equal(h.mainInput.focused, true);
    assert.equal(h.mainScrollView?.primary, true);
    terminal.send("x");
    assert.equal(h.mainInput.text, "MAIN_DRAFTx");
    assert.deepEqual(h.sent, []);
    terminal.send("\r");
    assert.deepEqual(h.sent, ["MAIN_DRAFTx"]);
    assert.deepEqual(composer.inputs, []);
    terminal.send(SWITCH);
    assert.equal(composer.focused, true);
  } finally {
    await h.cleanup();
  }
});

test("external editor honors the injected binding, paste, release, native veto, and focus", async () => {
  const h = await editorSplit("left-pane", false);
  const { terminal, parent, keys } = h;
  const methods = editorMethods(parent);
  const remapped = "\x1b[24~";
  try {
    keys.setUserBindings({ "app.editor.external": [] });
    terminal.send(EXTERNAL);
    keys.setUserBindings({ "app.editor.external": "f12" });
    terminal.send(EXTERNAL);
    terminal.send(SWITCH);
    terminal.send(remapped);
    terminal.send(SWITCH);
    const overlay = h.child.showOverlay(new SideInput());
    terminal.send(remapped);
    overlay.hide();
    for (const chunk of ["\x1b[200~", remapped, "\x1b[201~", "\x1b[200~abc\x1b[201~"]) terminal.send(chunk);
    terminal.send("\x1b[24;1:3~");
    await flushAsyncWork();
    assert.deepEqual(h.edits, []);
    assert.equal(terminal.drainCallCount, 1);
    assert.equal(h.mainInput.inputs.join("").includes(`\x1b[200~${remapped}\x1b[201~`), true);
    const input = h.mainInput.handleInput;
    h.mainInput.handleInput = () => {};
    terminal.send(remapped);
    await flushAsyncWork();
    assert.deepEqual(editorMethods(parent), methods);
    assert.deepEqual(h.edits, []);
    h.mainInput.handleInput = input;
    terminal.deferDrain();
    terminal.send(remapped);
    await flushAsyncWork();
    assert.equal(terminal.drainCallCount, 3);
    assert.deepEqual(h.edits, []);
    const blocking = h.child.showOverlay(new SideInput());
    terminal.resolveDrain();
    await flushAsyncWork();
    assert.deepEqual(h.edits, []);
    blocking.hide();
    terminal.send(remapped);
    await flushAsyncWork();
    assert.equal(h.edits.length, 1);
    await h.exit();
    assert.equal(h.mainInput.focused, true);
    assert.deepEqual(terminal.lifecycleDuringInput, []);
  } finally {
    await h.cleanup();
  }
});

test.each(["separate", "batched", "after selector"])("external editor after a native Main click: %s", async (route) => {
  const h = await editorSplit("right-pane", true);
  const { child, terminal } = h;
  let clicked = false;
  Object.assign(h.mainInput, {
    handleMouse(event: { type: string }) {
      if (event.type !== "click") return;
      clicked = true;
      return { handled: true, focus: true };
    },
  });
  try {
    if (route === "after selector") {
      const selector = new SideInput();
      h.replaceEditor(selector);
      terminal.send("x");
      assert.deepEqual(selector.inputs, ["x"]);
      // Selecting an item by mouse restores Pi's editor without a key reaching the adapter.
      h.replaceEditor(h.mainInput);
    } else {
      terminal.send(SWITCH);
    }
    child.renderNow(true);
    terminal.send("\x1b[<0;4;12M");
    if (route !== "batched") await flushAsyncWork();
    terminal.send("\x1b[<0;4;12m");
    assert.ok(clicked);
    assert.equal(h.mainInput.focused, true);
    terminal.send(EXTERNAL);
    await flushAsyncWork();
    await h.exit("edited");
    terminal.send("!");
    assert.equal(h.mainInput.text, "edited!");
    assert.deepEqual(h.sent, []);
    terminal.send("\r");
    assert.deepEqual(h.sent, ["edited!"]);
    assert.deepEqual(terminal.lifecycleDuringInput, []);
    terminal.send(SWITCH);
    assert.equal(h.side.focused, true);
  } finally {
    await h.cleanup();
  }
});

test("external editor distinguishes legacy Alt+[ from bracketed paste", async () => {
  const previous = isKittyProtocolActive();
  const h = await editorSplit("right-pane", true);
  const { terminal } = h;
  try {
    setKittyProtocolActive(false);
    h.keys.setUserBindings({ "app.editor.external": "alt+[" });
    for (const chunk of ["\x1b[200~", "\x1b[", "\x1b[201~"]) terminal.send(chunk);
    await flushAsyncWork();
    assert.deepEqual(h.edits, []);
    assert.equal(h.mainInput.inputs.join(""), "\x1b[200~\x1b[\x1b[201~");
    terminal.send("\x1b[");
    await flushAsyncWork();
    assert.equal(h.edits.length, 1);
    await h.exit();
    terminal.send("S");
    assert.equal(h.mainInput.text, "S");
    terminal.send("ENTINEL");
    terminal.send("\r");
    assert.deepEqual(h.sent, ["SENTINEL"]);
  } finally {
    await h.cleanup();
    setKittyProtocolActive(previous);
  }
});

test("literal 200~ after legacy Alt+[ leaves editor and workspace shortcuts active", async () => {
  const previous = isKittyProtocolActive();
  const h = await editorSplit("right-pane", true, false);
  const { terminal } = h;
  try {
    setKittyProtocolActive(false);
    h.keys.setUserBindings({ "app.editor.external": "alt+[" });
    for (const draft of ["", "200~"]) {
      terminal.send("\x1b[");
      await flushAsyncWork();
      assert.equal(h.edits.at(-1), draft);
      await h.exit();
      for (const key of "200~") terminal.send(key);
    }
    assert.deepEqual(h.edits, ["", "200~"]);
    assert.equal(h.mainInput.text, "200~200~");
    const copy = inputForCopyBinding(h.keys);
    terminal.send(copy);
    assert.ok(!h.mainInput.inputs.includes(copy));
    terminal.send(SWITCH);
    assert.equal(h.side.focused, true);
    terminal.send("\x03");
    await assert.rejects(h.running, /disposed/);
  } finally {
    await h.cleanup();
    setKittyProtocolActive(previous);
  }
});

test.each(["\x1b\r", "\n"])("external editor preserves Kitty Shift+Enter %j across drain", async (key) => {
  const previous = isKittyProtocolActive();
  const h = await editorSplit("right-pane", false);
  try {
    h.keys.setUserBindings({ "app.editor.external": "shift+enter" });
    setKittyProtocolActive(true);
    h.terminal.drain = async () => setKittyProtocolActive(false);
    h.terminal.send("draft");
    h.terminal.send(key);
    await flushAsyncWork();
    assert.equal(isKittyProtocolActive(), false);
    assert.deepEqual(h.edits, ["draft"]);
    await h.exit();
    assert.deepEqual(h.sent, []);
    h.terminal.send("\r");
    assert.deepEqual(h.sent, ["draft"]);
  } finally {
    await h.cleanup();
    setKittyProtocolActive(previous);
  }
});

test("external editor cancellation waits for a pending drain without launching", async () => {
  const h = await editorSplit("right-pane", false);
  try {
    const { terminal } = h;
    const count = terminal.lifecycle.length;
    terminal.deferDrain();
    terminal.send(EXTERNAL);
    await flushAsyncWork();
    assert.equal(terminal.drainCallCount, 2);
    h.close();
    await flushAsyncWork();
    assert.equal(terminal.drainCallCount, 2);
    assert.equal(terminal.lifecycle.length, count);
    terminal.resolveDrain();
    await h.running;
    assert.deepEqual(h.edits, []);
    assert.deepEqual(terminal.lifecycle.slice(count), ["stop", "start"]);
    terminal.send("y");
    assert.equal(h.mainInput.text, "y");
  } finally {
    await h.cleanup();
  }
});

test("a partial terminal stop during external editing restores native Main input", async () => {
  const h = await editorSplit("right-pane", true);
  try {
    const failure = new Error("stop failed after detaching input");
    h.terminal.failNextStop(failure);
    h.terminal.send(EXTERNAL);
    await assert.rejects(h.running, (error) => error instanceof AggregateError && error.errors.includes(failure));
    assert.deepEqual(h.edits, []);
    assert.deepEqual(h.terminal.lifecycle, ["start", "stop", "start"]);
    h.terminal.send("restored");
    assert.equal(h.mainInput.text, "restored");
  } finally {
    await h.cleanup();
  }
});

test("closing a native split during the editor drain restores Main without opening the editor", async () => {
  const h = await editorSplit("right-pane", true);
  try {
    h.terminal.deferDrain();
    h.terminal.send(EXTERNAL);
    await flushAsyncWork();
    assert.equal(h.terminal.drainCallCount, 1);
    h.close();
    await flushAsyncWork();
    h.terminal.resolveDrain();
    await h.running;
    assert.deepEqual(h.edits, []);
    assert.deepEqual(h.terminal.lifecycle, ["start", "stop", "start"]);
    h.terminal.send("main");
    assert.equal(h.mainInput.text, "main");
  } finally {
    await h.cleanup();
  }
});

test.each(["close", "quit"] as const)("external editor joins the native restart before %s", async (reason) => {
  const h = await editorSplit("right-pane", true);
  const { parent, terminal } = h;
  const originalStart = parent.start;
  let unrelated = 0;
  parent.start = () => {
    unrelated++;
  };
  const methods = editorMethods(parent);
  try {
    terminal.send(EXTERNAL);
    await flushAsyncWork();
    assert.equal(h.edits.length, 1);
    parent.start();
    await flushAsyncWork();
    assert.equal(unrelated, 1);
    assert.equal(terminal.onInput, undefined);
    const count = terminal.lifecycle.length;
    terminal.writes.length = 0;
    if (reason === "quit") h.quit();
    else h.close();
    const outcome = h.running.catch((error: unknown) => error);
    await flushAsyncWork();
    assert.equal(terminal.drainCallCount, 1);
    assert.equal(terminal.lifecycle.length, count);
    assert.deepEqual(terminal.writes, []);
    await h.exit();
    if (reason === "quit") assert.match(String(await outcome), /disposed/);
    else await h.running;
    assert.deepEqual(editorMethods(parent), methods);
    assert.equal(unrelated, reason === "quit" ? 1 : 2);
    assert.equal(terminal.onInput, undefined);
    assert.equal(terminal.lifecycle.slice(count).includes("start"), false);
  } finally {
    await h.cleanup();
    parent.start = originalStart;
  }
});

function createNativeFullscreenHarness(keybindings = createBtwTestKeybindings()) {
  const events: string[] = [];
  const writes: string[] = [];
  let handleInput: ((data: string) => void) | undefined;
  const terminal = {
    columns: 80,
    rows: 12,
    start(onInput: (data: string) => void) {
      handleInput = onInput;
    },
    stop() {},
    write(data: string) {
      writes.push(data);
    },
    hideCursor() {},
    showCursor() {},
  } as never;
  let mainFrame = "initial";
  let mainRenderCount = 0;
  const parent = {
    mode: "regular",
    terminal,
    render(width: number) {
      mainRenderCount += 1;
      return [
        ...Array.from({ length: 30 }, (_, index) => `main history ${index + 1}`),
        `\u001b[44mMAIN ${mainFrame}\u001b[49m`,
        "main editor draft",
      ].map((line) => line.slice(0, width));
    },
    invalidate() {},
    getShowHardwareCursor: () => false,
    stop(options?: { preserveScreen?: boolean }) {
      events.push(`parent.stop:${String(options?.preserveScreen)}`);
    },
    start() {
      events.push("parent.start");
    },
    renderNow(force?: boolean) {
      events.push(`parent.renderNow:${String(force)}`);
    },
    requestRender() {},
  } as unknown as TUI;
  let outerComponent: FakeComponent | undefined;
  let outerDone: ((value: unknown) => void) | undefined;
  let editorText = "main draft";
  const theme = {
    fg: (_color: string, text: string) => text,
    bg: (_color: string, text: string) => text,
    underline: (text: string) => text,
    inverse: (text: string) => text,
    bold: (text: string) => text,
  };
  const ctx = {
    sessionManager: {
      getBranch: () => [
        {
          type: "message",
          message: { role: "user", content: "main thread context" },
        },
      ],
    },
    ui: {
      custom: async (factory: (...args: never[]) => FakeComponent) => {
        const result = new Promise<unknown>((resolve) => {
          outerDone = resolve;
        });
        outerComponent = factory(
          parent as never,
          theme as never,
          keybindings as never,
          ((value: unknown) => outerDone?.(value)) as never,
        );
        return result;
      },
      getEditorText: () => editorText,
      setEditorText: (value: string) => {
        editorText = value;
      },
    },
  } as never;
  return {
    ctx,
    events,
    writes,
    get outerComponent() {
      return outerComponent;
    },
    get input() {
      assert.ok(handleInput);
      return handleInput;
    },
    setMainFrame(value: string) {
      mainFrame = value;
    },
    get mainRenderCount() {
      return mainRenderCount;
    },
  };
}

async function startClipboardSelection(
  copy: (text: string) => Promise<void>,
  options: {
    copyOnSelect?: boolean;
    copyBinding?: BtwTestCopyBinding;
    select?: boolean;
    onInput?: (data: string) => void;
  } = {},
) {
  const copyBinding = options.copyBinding ?? "ctrl+y";
  const keybindings = createBtwTestKeybindings(copyBinding);
  const harness = createNativeFullscreenHarness(keybindings);
  let sideTui: TUI | undefined;
  let closeSide: (() => void) | undefined;
  const running = runBtwFullscreen(
    harness.ctx,
    (fullscreenCtx) =>
      fullscreenCtx.ui.custom<"closed">((tui, _theme, _keys, done) => {
        sideTui = tui;
        closeSide = () => done("closed");
        return {
          render: () => ["\u001b[31mcopy me\u001b[39m"],
          handleInput: options.onInput,
          invalidate() {},
          dispose() {},
        };
      }),
    { copyOnSelect: options.copyOnSelect },
    { copyToClipboard: copy },
  );
  await flushAsyncWork();
  assert.ok(sideTui);
  assert.ok(closeSide);
  sideTui.renderNow(true);
  harness.writes.length = 0;
  if (options.select !== false) {
    harness.input("\u001b[<0;1;1M");
    harness.input("\u001b[<0;7;1m");
  }
  return {
    harness,
    running,
    sideTui,
    closeSide,
    copyInput: inputForCopyBinding(keybindings),
  };
}

test.each([
  ["left-pane", /SIDE.*MAIN initial/u],
  ["right-pane", /MAIN initial.*SIDE/u],
] as const)("dedicated workspace renders the configured %s split with Pi's live main TUI", async (layout, order) => {
  const harness = createNativeFullscreenHarness();
  let sideTui: TUI | undefined;
  let closeSide: (() => void) | undefined;
  let notifyMainThreadUpdate = () => {};
  let mainThreadSubscribed = false;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((tui, _theme, _keys, done) => {
        sideTui = tui;
        closeSide = () => done("closed");
        return {
          render: () => Array.from({ length: 12 }, () => "SIDE"),
          invalidate() {},
        };
      }),
    {
      layout,
      subscribeMainThreadUpdates: (listener) => {
        mainThreadSubscribed = true;
        notifyMainThreadUpdate = listener;
        return () => {
          mainThreadSubscribed = false;
          if (notifyMainThreadUpdate === listener) notifyMainThreadUpdate = () => {};
        };
      },
    },
  );
  await flushAsyncWork();
  assert.ok(sideTui);
  assert.ok(closeSide);
  sideTui.renderNow(true);
  const styledOutput = harness.writes.join("");
  const output = stripVTControlCharacters(styledOutput);
  assert.match(output, order);
  assert.equal(styledOutput.includes("\u001b[44mMAIN initial\u001b[49m"), true);

  const mainPaneColumn = layout === "left-pane" ? 70 : 10;
  harness.input(`\u001b[<0;${mainPaneColumn};5M`);
  await Promise.resolve();

  harness.writes.length = 0;
  harness.setMainFrame("updated");
  notifyMainThreadUpdate();
  await waitForCondition(
    () => stripVTControlCharacters(harness.writes.join("")).includes("MAIN updated"),
    "live main-thread refresh should render the updated parent TUI after main-pane focus",
  );

  harness.writes.length = 0;
  harness.input(`\u001b[<64;${mainPaneColumn};5M`);
  sideTui.renderNow(true);
  assert.match(stripVTControlCharacters(harness.writes.join("")), /main history 20/u);

  closeSide();
  assert.equal(await running, "closed");
  assert.equal(mainThreadSubscribed, false);
  const renderCountAfterClose = harness.mainRenderCount;
  notifyMainThreadUpdate();
  await flushAsyncWork();
  assert.equal(harness.mainRenderCount, renderCountAfterClose);
});

test.each([
  ["left-pane", 70, 10],
  ["right-pane", 10, 70],
] as const)(
  "native terminal click focus routes %s keyboard and paste input to either pane",
  async (layout, mainColumn, sideColumn) => {
    const harness = createInputHandoffHarness();
    const sideInput = new SideInput();
    let closeSide: (() => void) | undefined;
    const running = runBtwFullscreen(
      harness.ctx,
      (ctx) =>
        ctx.ui.custom<"closed">((_tui, _theme, _keys, done) => {
          closeSide = () => done("closed");
          return sideInput;
        }),
      { layout },
    );

    try {
      await flushAsyncWork();
      assert.ok(closeSide);
      assert.equal(sideInput.focused, true);
      assert.equal(harness.mainInput.focused, false);

      harness.terminal.send("side key");
      assert.deepEqual(sideInput.inputs, ["side key"]);

      harness.terminal.send(`\u001b[<0;${mainColumn};5M`);
      await Promise.resolve();
      assert.equal(sideInput.focused, false);
      assert.equal(harness.mainInput.focused, true);

      harness.terminal.send("main key");
      harness.terminal.send(`\u001b[<64;${sideColumn};5M`);
      harness.terminal.send(`\u001b[<32;${sideColumn};5M`);
      await Promise.resolve();
      harness.terminal.send("still main");
      assert.equal(harness.mainInput.focused, true);
      assert.deepEqual(harness.mainInput.inputs.slice(0, 2), ["main key", "still main"]);

      const pasted = ["\u001b[200~", `\u001b[<0;${sideColumn};5M`, "mouse-shaped text", "\u001b[201~"];
      for (const chunk of pasted) harness.terminal.send(chunk);
      await Promise.resolve();
      assert.equal(harness.mainInput.focused, true);
      assert.deepEqual(harness.mainInput.inputs.slice(2), pasted);

      harness.terminal.send(`\u001b[<0;${sideColumn};5M`);
      await Promise.resolve();
      assert.equal(sideInput.focused, true);
      assert.equal(harness.mainInput.focused, false);
      harness.terminal.send("side again");
      assert.deepEqual(sideInput.inputs, ["side key", "side again"]);

      closeSide();
      assert.equal(await running, "closed");
      assert.equal(harness.mainInput.focused, true);
      harness.terminal.send("restored");
      assert.equal(harness.mainInput.inputs.at(-1), "restored");
    } finally {
      closeSide?.();
      await running.catch(() => {});
      harness.parent.stop();
    }
  },
);

test.each([
  ["left-pane", 41, 25],
  ["right-pane", 40, 56],
] as const)(
  "dragging the %s divider updates both panes, saves once on release, and waits for durability",
  async (layout, startColumn, targetColumn) => {
    const harness = createInputHandoffHarness();
    const side = new SideInput();
    let sideTui: TUI | undefined;
    let closeSide: (() => void) | undefined;
    let releaseSave!: () => void;
    let markSaveStarted!: () => void;
    const saveStarted = new Promise<void>((resolve) => {
      markSaveStarted = resolve;
    });
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const savedRatios: number[] = [];
    const running = runBtwFullscreen(
      harness.ctx,
      (ctx) =>
        ctx.ui.custom<"closed">((tui, _theme, _keys, done) => {
          sideTui = tui;
          closeSide = () => done("closed");
          return side;
        }),
      {
        layout,
        sidePaneRatio: 0.5,
        persistSidePaneRatio: async (ratio, signal) => {
          savedRatios.push(ratio);
          assert.equal(signal.aborted, false);
          markSaveStarted();
          await saveGate;
        },
      },
    );

    try {
      await flushAsyncWork();
      assert.ok(sideTui);
      assert.ok(closeSide);
      sideTui.renderNow(true);

      harness.terminal.send(`\u001b[<0;${startColumn};5M`);
      harness.terminal.send(`\u001b[<32;${targetColumn};5M`);
      harness.terminal.send(`\u001b[<0;${targetColumn};5m`);
      await saveStarted;
      sideTui.renderNow(true);

      assert.equal(side.widths.at(-1), 24);
      assert.equal(side.focused, true, "dragging the divider must not move keyboard focus");
      assert.deepEqual(savedRatios, [0.3038]);

      let settled = false;
      void running.finally(() => {
        settled = true;
      });
      closeSide();
      await Promise.resolve();
      assert.equal(settled, false, "fullscreen completion must await the pending settings write");

      releaseSave();
      assert.equal(await running, "closed");
      assert.equal(settled, true);
    } finally {
      releaseSave?.();
      closeSide?.();
      await running.catch(() => undefined);
      harness.parent.stop();
    }
  },
);

test("a divider release at a new column preserves side-pane keyboard focus", async () => {
  const harness = createInputHandoffHarness();
  const side = new SideInput();
  const savedRatios: number[] = [];
  let sideTui: TUI | undefined;
  let closeSide: (() => void) | undefined;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((tui, _theme, _keys, done) => {
        sideTui = tui;
        closeSide = () => done("closed");
        return side;
      }),
    {
      layout: "left-pane",
      sidePaneRatio: 0.5,
      persistSidePaneRatio: async (ratio) => {
        savedRatios.push(ratio);
      },
    },
  );

  try {
    await flushAsyncWork();
    assert.ok(sideTui);
    assert.ok(closeSide);
    sideTui.renderNow(true);

    harness.terminal.send("\u001b[<0;41;5M");
    harness.terminal.send("\u001b[<32;25;5M");
    harness.terminal.send("\u001b[<0;50;5m");
    await flushAsyncWork();
    sideTui.renderNow(true);

    assert.equal(side.widths.at(-1), 49);
    assert.equal(side.focused, true);
    assert.equal(harness.mainInput.focused, false);
    assert.deepEqual(savedRatios, [0.6203]);

    closeSide();
    assert.equal(await running, "closed");
  } finally {
    closeSide?.();
    await running.catch(() => undefined);
    harness.parent.stop();
  }
});

test("a saved divider ratio carries into the next split pane", async () => {
  const harness = createInputHandoffHarness();
  const firstSide = new SideInput();
  const secondSide = new SideInput();
  let sideTui: TUI | undefined;
  let closeFirst: (() => void) | undefined;
  let closeSecond: (() => void) | undefined;
  let releaseSave!: () => void;
  let markSaveStarted!: () => void;
  const saveStarted = new Promise<void>((resolve) => {
    markSaveStarted = resolve;
  });
  const saveGate = new Promise<void>((resolve) => {
    releaseSave = resolve;
  });
  const running = runBtwFullscreen(
    harness.ctx,
    async (ctx) => {
      await ctx.ui.custom<"first closed">((tui, _theme, _keys, done) => {
        sideTui = tui;
        closeFirst = () => done("first closed");
        return firstSide;
      });
      return ctx.ui.custom<"second closed">((tui, _theme, _keys, done) => {
        sideTui = tui;
        closeSecond = () => done("second closed");
        return secondSide;
      });
    },
    {
      layout: "left-pane",
      sidePaneRatio: 0.5,
      persistSidePaneRatio: async (_ratio, signal) => {
        assert.equal(signal.aborted, false);
        markSaveStarted();
        await saveGate;
      },
    },
  );

  try {
    await flushAsyncWork();
    assert.ok(sideTui);
    assert.ok(closeFirst);
    sideTui.renderNow(true);

    harness.terminal.send("\u001b[<0;41;5M");
    harness.terminal.send("\u001b[<32;25;5M");
    harness.terminal.send("\u001b[<0;25;5m");
    await saveStarted;

    closeFirst();
    await flushAsyncWork();
    assert.ok(closeSecond);
    assert.deepEqual(secondSide.widths, [], "the next split must wait for the current ratio write");

    releaseSave();
    await waitForCondition(() => secondSide.widths.length > 0, "the next split pane did not mount");
    assert.equal(secondSide.widths.at(-1), 24);

    closeSecond();
    assert.equal(await running, "second closed");
  } finally {
    releaseSave?.();
    closeFirst?.();
    closeSecond?.();
    await running.catch(() => undefined);
    harness.parent.stop();
  }
});

test("a failed divider save restores the last confirmed ratio and reports a sanitized error", async () => {
  const harness = createInputHandoffHarness();
  const side = new SideInput();
  let sideTui: TUI | undefined;
  let closeSide: (() => void) | undefined;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((tui, _theme, _keys, done) => {
        sideTui = tui;
        closeSide = () => done("closed");
        return side;
      }),
    {
      layout: "left-pane",
      sidePaneRatio: 0.6,
      persistSidePaneRatio: async () => {
        throw new Error("disk full\u001b]52;c;mock-terminal-payload\u0007");
      },
    },
  );

  try {
    await flushAsyncWork();
    assert.ok(sideTui);
    assert.ok(closeSide);
    sideTui.renderNow(true);

    harness.terminal.send("\u001b[<0;48;5M");
    harness.terminal.send("\u001b[<32;25;5M");
    harness.terminal.send("\u001b[<0;25;5m");
    await flushAsyncWork();
    sideTui.renderNow(true);

    assert.equal(side.widths.at(-1), 47);
    assert.equal(harness.notifications.length, 1);
    assert.match(harness.notifications[0] ?? "", /pane width was not saved.*previous value.*disk full/i);
    assert.equal(
      [...(harness.notifications[0] ?? "")].some((character) => {
        const code = character.charCodeAt(0);
        return code <= 31 || (code >= 127 && code <= 159);
      }),
      false,
    );

    closeSide();
    assert.equal(await running, "closed");
  } finally {
    closeSide?.();
    await running.catch(() => undefined);
    harness.parent.stop();
  }
});

test("a failed divider save still rolls back when a later press does not move", async () => {
  const harness = createInputHandoffHarness();
  const side = new SideInput();
  let sideTui: TUI | undefined;
  let closeSide: (() => void) | undefined;
  let rejectSave!: (error: Error) => void;
  let markSaveStarted!: () => void;
  const saveStarted = new Promise<void>((resolve) => {
    markSaveStarted = resolve;
  });
  let saveAttempts = 0;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((tui, _theme, _keys, done) => {
        sideTui = tui;
        closeSide = () => done("closed");
        return side;
      }),
    {
      layout: "left-pane",
      sidePaneRatio: 0.6,
      persistSidePaneRatio: () => {
        saveAttempts += 1;
        markSaveStarted();
        return new Promise<void>((_resolve, reject) => {
          rejectSave = reject;
        });
      },
    },
  );

  try {
    await flushAsyncWork();
    assert.ok(sideTui);
    assert.ok(closeSide);
    sideTui.renderNow(true);

    harness.terminal.send("\u001b[<0;48;5M");
    harness.terminal.send("\u001b[<32;25;5M");
    harness.terminal.send("\u001b[<0;25;5m");
    await saveStarted;
    sideTui.renderNow(true);

    harness.terminal.send("\u001b[<0;25;5M");
    rejectSave(new Error("disk full"));
    await flushAsyncWork();
    harness.terminal.send("\u001b[<0;25;5m");
    await flushAsyncWork();
    sideTui.renderNow(true);

    assert.equal(side.widths.at(-1), 47);
    assert.equal(saveAttempts, 1);

    closeSide();
    assert.equal(await running, "closed");
  } finally {
    closeSide?.();
    await running.catch(() => undefined);
    harness.parent.stop();
  }
});

test("hard cancellation aborts a pending divider save without reporting a persistence failure", async () => {
  const harness = createInputHandoffHarness();
  let sideTui: TUI | undefined;
  let markSaveStarted!: () => void;
  const saveStarted = new Promise<void>((resolve) => {
    markSaveStarted = resolve;
  });
  let saveAborted = false;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((tui, _theme, _keys, done) => {
        sideTui = tui;
        const side = new SideInput();
        const handleInput = side.handleInput.bind(side);
        side.handleInput = (data: string) => {
          handleInput(data);
          if (data === "\u0003") done("closed");
        };
        return side;
      }),
    {
      layout: "left-pane",
      persistSidePaneRatio: (_ratio, signal) =>
        new Promise<void>((_resolve, reject) => {
          markSaveStarted();
          signal.addEventListener(
            "abort",
            () => {
              saveAborted = true;
              reject(signal.reason);
            },
            { once: true },
          );
        }),
    },
  );

  try {
    await flushAsyncWork();
    assert.ok(sideTui);
    sideTui.renderNow(true);
    harness.terminal.send("\u001b[<0;41;5M");
    harness.terminal.send("\u001b[<32;25;5M");
    harness.terminal.send("\u001b[<0;25;5m");
    await saveStarted;

    harness.terminal.send("\u0003");

    assert.equal(await running, "closed");
    assert.equal(saveAborted, true);
    assert.deepEqual(harness.notifications, []);
  } finally {
    await running.catch(() => undefined);
    harness.parent.stop();
  }
});

test.each(["left-pane", "right-pane"] as const)(
  "fullscreen main-thread layout is constrained inside the %s workspace pane",
  async (layout) => {
    const harness = createInputHandoffHarness(createBtwTestKeybindings(), { fullscreenParent: true });
    let sideTui: TUI | undefined;
    let closeSide: (() => void) | undefined;
    const running = runBtwFullscreen(
      harness.ctx,
      (ctx) =>
        ctx.ui.custom<"closed">((tui, _theme, _keys, done) => {
          sideTui = tui;
          closeSide = () => done("closed");
          return new SideInput();
        }),
      { layout },
    );

    try {
      await flushAsyncWork();
      assert.ok(sideTui);
      assert.ok(closeSide);
      assert.ok(harness.mainScrollView);
      sideTui.renderNow(true);

      assert.equal(harness.mainScrollView.viewportHeight, harness.terminal.rows - 1);
      assert.equal(harness.mainScrollView.scrollTop, 80 - (harness.terminal.rows - 1));

      closeSide();
      assert.equal(await running, "closed");
      assert.equal(harness.mainScrollView.primary, true);
    } finally {
      closeSide?.();
      await running.catch(() => {});
      harness.parent.stop();
    }
  },
);

test.each([
  ["left-pane", 70],
  ["right-pane", 10],
] as const)("resizing the %s workspace returns focus to its visible side pane", async (layout, mainColumn) => {
  const harness = createInputHandoffHarness();
  const side = new SideInput();
  let sideTui: TUI | undefined;
  let closeSide: (() => void) | undefined;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((tui, _theme, _keys, done) => {
        sideTui = tui;
        closeSide = () => done("closed");
        return side;
      }),
    { layout },
  );

  try {
    await flushAsyncWork();
    assert.ok(sideTui);
    assert.ok(closeSide);
    sideTui.renderNow(true);

    harness.terminal.send(`\u001b[<0;${mainColumn};5M`);
    await Promise.resolve();
    assert.equal(harness.mainInput.focused, true);
    assert.equal(side.focused, false);

    harness.terminal.columns = 79;
    sideTui.renderNow(true);
    assert.equal(harness.mainInput.focused, false);
    assert.equal(side.focused, true);

    closeSide();
    assert.equal(await running, "closed");
  } finally {
    closeSide?.();
    await running.catch(() => {});
    harness.parent.stop();
  }
});

test.each([
  ["left-pane", 70],
  ["right-pane", 10],
] as const)("%s click focus routes native viewport actions to the main pane", async (layout, mainColumn) => {
  const keybindings = new KeybindingsManager(BTW_TEST_KEYBINDINGS, {
    "app.message.copy": "ctrl+y",
    "tui.altScreen.pageUp": "ctrl+u",
    "tui.altScreen.previousPrompt": "ctrl+p",
    "tui.altScreen.search": "ctrl+f",
    "tui.altScreen.bottom": "ctrl+b",
  });
  const previous = getKeybindings();
  setKeybindings(keybindings);
  const harness = createInputHandoffHarness(keybindings, { fullscreenParent: true });
  const side = new ScrollableSideInput();
  let sideTui: TUI | undefined;
  let closeSide: (() => void) | undefined;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((tui, _theme, _keys, done) => {
        sideTui = tui;
        closeSide = () => done("closed");
        return side;
      }),
    { layout },
  );

  try {
    await flushAsyncWork();
    assert.ok(sideTui);
    assert.ok(closeSide);
    assert.ok(harness.mainScrollView);
    sideTui.renderNow(true);

    const initialSideTop = side.scrollView.scrollTop;
    const initialMainTop = harness.mainScrollView.scrollTop;
    harness.terminal.send("\u0015");
    sideTui.renderNow(true);
    assert.ok(side.scrollView.scrollTop < initialSideTop);
    assert.equal(harness.mainScrollView.scrollTop, initialMainTop);

    harness.terminal.send(`\u001b[<0;${mainColumn};5M`);
    await Promise.resolve();
    sideTui.renderNow(true);

    const sideTopBeforeMainActions = side.scrollView.scrollTop;
    harness.terminal.send("\u0015");
    sideTui.renderNow(true);
    assert.ok(harness.mainScrollView.scrollTop < initialMainTop);
    assert.equal(side.scrollView.scrollTop, sideTopBeforeMainActions);

    harness.terminal.send("\u0002");
    sideTui.renderNow(true);
    assert.equal(harness.mainScrollView.scrollTop, initialMainTop);
    harness.terminal.send("\u0010");
    sideTui.renderNow(true);
    assert.equal(harness.mainScrollView.scrollTop, 60);
    assert.equal(side.scrollView.scrollTop, sideTopBeforeMainActions);

    harness.terminal.send("\u0006");
    harness.terminal.send("MAIN NEEDLE");
    sideTui.renderNow(true);
    assert.ok(harness.mainScrollView.scrollTop < 60);
    assert.equal(side.scrollView.scrollTop, sideTopBeforeMainActions);
    harness.terminal.send("\u001b");

    closeSide();
    assert.equal(await running, "closed");
    assert.equal(harness.mainScrollView.primary, true);
    assert.equal(side.scrollView.primary, true);
  } finally {
    closeSide?.();
    await running.catch(() => {});
    harness.parent.stop();
    setKeybindings(previous);
  }
});

test.each([
  ["custom exit", "\u0011", false, undefined],
  ["hard cancel", "\u0003", false, undefined],
  ["custom exit with overlay", "\u0011", true, undefined],
  ["hard cancel with overlay", "\u0003", true, undefined],
  ["hard cancel from a split pane", "\u0003", false, "left-pane"],
] as const)(
  "native terminal smoke: %s restores parent input after cycling thinking",
  async (_label, exitInput, nested, layout) => {
    initTheme("dark");
    const keys = createBtwTestKeybindings();
    const previous = getKeybindings();
    setKeybindings(keys);
    const harness = createInputHandoffHarness(keys);
    let cycleCount = 0;
    let overlayInput = 0;
    let side: TUI | undefined;
    const running = runBtwFullscreen(
      harness.ctx,
      (ctx) =>
        ctx.ui.custom<TranscriptPagerAction>((tui, theme, keybindings, done) => {
          side = tui;
          return new BtwTranscriptPager(tui, theme, [], done, {
            thinking: {
              level: "low",
              levels: ["low", "high"],
              keybindings,
              onChange: () => {
                cycleCount += 1;
              },
            },
          });
        }),
      {
        keybindings: { exit: "ctrl+q", cycleThinkingLevel: "f6", bringToMain: "f7" },
        ...(layout ? { layout } : {}),
      },
    );
    try {
      await flushAsyncWork();
      assert.ok(side);
      side.renderNow(true);
      harness.terminal.send("\u001b[17~");
      assert.equal(cycleCount, 1);
      if (nested)
        side.showOverlay({
          render: () => ["nested"],
          invalidate() {},
          handleInput() {
            overlayInput += 1;
          },
        });
      harness.terminal.deferDrain();
      harness.terminal.send(exitInput);
      await flushAsyncWork();
      assert.deepEqual(harness.terminal.lifecycle, ["start", "stop", "start"]);
      assert.deepEqual(harness.terminal.lifecycleDuringInput, []);
      assert.equal(overlayInput, 0);
      harness.terminal.resolveDrain();
      assert.deepEqual(await running, { kind: "close" });
      harness.terminal.send("restored");
      assert.equal(harness.mainInput.text, "restored");
      assert.deepEqual(harness.terminal.lifecycleDuringInput, []);
    } finally {
      harness.terminal.resolveDrain();
      harness.parent.stop();
      setKeybindings(previous);
    }
  },
);

test("native terminal smoke: custom bring-to-main preserves an expanded pasted draft", async () => {
  initTheme("dark");
  const keys = createBtwTestKeybindings();
  const previous = getKeybindings();
  setKeybindings(keys);
  const harness = createInputHandoffHarness(keys);
  let side: TUI | undefined;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<TranscriptPagerAction>((tui, theme, _keys, done) => {
        side = tui;
        return new BtwTranscriptPager(
          tui,
          theme,
          [
            {
              kind: "answered",
              question: "Q",
              answer: "A",
              response: {
                role: "assistant",
                content: [{ type: "text", text: "A" }],
                stopReason: "stop",
              } as never,
            },
          ],
          done,
        );
      }),
    { keybindings: { bringToMain: "f7" } },
  );
  try {
    await flushAsyncWork();
    assert.ok(side);
    side.renderNow(true);
    const draft = "pasted draft ".repeat(300);
    harness.terminal.send(`\u001b[200~${draft}\u001b[201~`);
    harness.terminal.send("\u001b[18~");
    assert.deepEqual(await running, { kind: "bringToMain", questionDraft: draft });
    harness.terminal.send("main");
    assert.equal(harness.mainInput.text, "main");
  } finally {
    harness.parent.stop();
    setKeybindings(previous);
  }
});

test("native terminal smoke: split pasted exit bytes do not cancel streaming; explicit exit aborts once", async () => {
  initTheme("dark");
  const keys = createBtwTestKeybindings();
  const previous = getKeybindings();
  setKeybindings(keys);
  const harness = createInputHandoffHarness(keys);
  let view: BtwAnsweringView | undefined;
  let cancellations = 0;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((tui, theme, keybindings, done) => {
        view = new BtwAnsweringView(
          tui,
          theme,
          [],
          "question",
          () => {
            cancellations += 1;
            done("closed");
          },
          "low",
          {
            steering: {
              questions: [],
              onSubmit() {},
              thinking: { level: "low", levels: ["low", "high"], keybindings, onChange() {} },
            },
          },
        );
        return view;
      }),
    { keybindings: { exit: "ctrl+q" } },
  );
  try {
    await flushAsyncWork();
    assert.ok(view);
    for (const data of ["\x1b[200~", "\x11", "\x03", "\x1b[201~\x1b[200~", "\x11", "\x1b[201", "~"]) {
      harness.terminal.send(data);
    }
    assert.equal(view.signal.aborted, false);
    assert.equal(cancellations, 0);
    harness.terminal.send("\u0011");
    assert.equal(await running, "closed");
    assert.equal(view.signal.aborted, true);
    view.dispose();
    assert.equal(cancellations, 1);
  } finally {
    view?.dispose();
    harness.parent.stop();
    setKeybindings(previous);
  }
});

test("Ctrl+C aborts fullscreen-owned preparation before it can open stale UI", async () => {
  const harness = createHarness();
  let releasePreparation: (() => void) | undefined;
  let observedAbort = false;
  const running = runBtwFullscreen(
    harness.ctx,
    async (ctx) => {
      await new Promise<void>((resolve) => {
        releasePreparation = resolve;
      });
      observedAbort = ctx.signal?.aborted === true;
      return "closed";
    },
    {},
    { createTui: harness.createTui },
  );
  await flushAsyncWork();
  assert.ok(releasePreparation);

  harness.input("\u0003");
  releasePreparation();

  assert.equal(await running, "closed");
  assert.equal(observedAbort, true);
  assert.equal(harness.events.filter((event) => event === "fullscreen.stop:true").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
});

test("fullscreen disposal aborts owned preparation and restores the parent", async () => {
  const harness = createHarness();
  let releasePreparation: (() => void) | undefined;
  let observedAbort = false;
  const running = runBtwFullscreen(
    harness.ctx,
    async (ctx) => {
      await new Promise<void>((resolve) => {
        releasePreparation = resolve;
      });
      observedAbort = ctx.signal?.aborted === true;
      return "closed";
    },
    {},
    { createTui: harness.createTui },
  );
  await flushAsyncWork();
  assert.ok(releasePreparation);
  assert.ok(harness.outerComponent);

  harness.outerComponent.dispose();
  releasePreparation();

  assert.equal(await running, "closed");
  assert.equal(observedAbort, true);
  assert.equal(harness.events.filter((event) => event === "fullscreen.stop:true").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
});

test("upstream cancellation closes a mounted composer and restores the parent", async () => {
  const controller = new AbortController();
  const harness = createHarness({ signal: controller.signal });
  let fullscreenSignal: AbortSignal | undefined;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<TranscriptPagerAction>((tui, theme, _keybindings, done) => {
        fullscreenSignal = ctx.signal;
        return new BtwTranscriptPager(tui, theme, [], done);
      }),
    {},
    { createTui: harness.createTui },
  );
  await flushAsyncWork();
  assert.ok(fullscreenSignal);
  assert.notEqual(fullscreenSignal, controller.signal);
  assert.equal(harness.events.includes("fullscreen.layout"), true);

  controller.abort();

  assert.deepEqual(await running, { kind: "close" });
  assert.equal(fullscreenSignal.aborted, true);
  assert.equal(harness.events.filter((event) => event === "fullscreen.stop:true").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
});

test.each(["left-pane", "right-pane"] as const)(
  "%s uses one renderer and restores the live Pi layout",
  async (layout) => {
    const h = createInputHandoffHarness(createBtwTestKeybindings(), { fullscreenParent: true, editorText: "draft" });
    const parent = h.parent as TuiAltScreen;
    const root = Reflect.get(parent, "layoutRoot");
    const children = [...parent.children];
    const seen: string[] = [];
    const remove = parent.addInputListener((data) => {
      seen.push(data);
    });
    parent.setCopyOnSelect(true);
    const side = new ScrollableSideInput();
    let view: TUI | undefined;
    let close!: () => void;
    h.terminal.writes.length = 0;
    const running = runBtwFullscreen(
      h.ctx,
      (ctx) =>
        ctx.ui.custom<void>((tui, _theme, _keys, done) => {
          view = tui;
          close = done;
          return side;
        }),
      { layout, copyOnSelect: false, keybindings: { switchPane: "f6" } },
    );
    try {
      await flushAsyncWork();
      assert.equal(view, parent);
      assert.notEqual(Reflect.get(parent, "layoutRoot"), root);
      assert.equal(parent.getCopyOnSelect(), false);
      assert.equal(parent.hasOverlay(), false);
      assert.deepEqual(parent.children, children);
      h.terminal.send(SWITCH);
      h.terminal.send("!");
      assert.equal(h.mainInput.text, "draft!");
      assert.deepEqual(seen, ["!"]);
      close();
      await running;
      assert.equal(Reflect.get(parent, "layoutRoot"), root);
      assert.equal(parent.getFocusedComponent(), h.mainInput);
      assert.equal(parent.getCopyOnSelect(), true);
      assert.deepEqual(h.terminal.lifecycle, ["start"]);
      assert.equal(h.terminal.drainCallCount, 0);
      for (const sequence of ["\x1b[?1049h", "\x1b[?1049l", "\x1b[2J"]) {
        assert.ok(!h.terminal.writes.join("").includes(sequence));
      }
      const before = h.mainScrollView?.scrollTop;
      assert.ok(before);
      h.terminal.send("\x1b[5~");
      assert.ok(h.mainScrollView && h.mainScrollView.scrollTop < before);
      h.terminal.send(SWITCH);
      assert.equal(seen.at(-1), SWITCH);
    } finally {
      remove();
      close?.();
      await running.catch(() => {});
      parent.stop();
    }
  },
);

test("opening and closing a Main dialog cannot redirect side input", async () => {
  const h = await editorSplit("right-pane", true);
  const dialog = new MainInput();
  try {
    h.terminal.send(SWITCH);
    h.replaceEditor(dialog);
    h.terminal.send("\r");
    assert.deepEqual(dialog.inputs, []);
    assert.equal(h.side.inputs.at(-1), "\r");
    assert.equal(h.side.focused, true);
    h.replaceEditor(h.mainInput);
    h.terminal.send(" still side");
    assert.equal(h.side.text, "side draft still side");
    assert.equal(h.mainInput.text, "");
    assert.equal(h.mainScrollView?.primary, false);
    h.terminal.send(SWITCH);
    h.terminal.send("main");
    assert.equal(h.mainInput.text, "main");
  } finally {
    await h.cleanup();
  }
});

test.each(["side", "main", "overlay"])("a live Main selector survives pane switches and exit from %s", async (exit) => {
  const h = await editorSplit("left-pane", true);
  const selector = Object.assign(new MainInput(), { capturesViewportInput: true });
  try {
    if (exit === "main") {
      const wrapper = new Container();
      wrapper.addChild(selector);
      h.replaceEditor(wrapper, selector);
    } else {
      h.replaceEditor(selector);
    }
    h.terminal.send(SWITCH);
    h.terminal.send(" side");
    h.terminal.send(SWITCH);
    assert.equal(selector.focused, true);
    h.terminal.send("\x1b[5~");
    assert.deepEqual(selector.inputs, ["\x1b[5~"]);
    h.terminal.send("selected");
    assert.equal(selector.text, "selected");
    assert.equal(h.mainInput.text, "");
    if (exit !== "main") h.terminal.send(SWITCH);
    const overlay = exit === "overlay" ? h.parent.showOverlay(new SideInput()) : undefined;
    h.close();
    await h.running;
    if (overlay) {
      assert.ok(overlay.isFocused());
      overlay.hide();
    }
    assert.equal(h.parent.getFocusedComponent(), selector);
    h.terminal.send("!");
    assert.equal(selector.text, "selected!");
    assert.equal(h.mainInput.focused, false);
  } finally {
    await h.cleanup();
  }
});

test("native split cancellation closes its search and preserves an unrelated overlay's focus", async () => {
  const keys = createBtwTestKeybindings();
  keys.setUserBindings({ "tui.altScreen.search": "ctrl+f" });
  const previous = getKeybindings();
  setKeybindings(keys);
  const h = createInputHandoffHarness(keys, { fullscreenParent: true });
  const overlay = new SideInput();
  const running = runBtwFullscreen(
    h.ctx,
    (ctx) =>
      ctx.ui.custom<void>((_tui, _theme, _keys, done) => {
        const side = new ScrollableSideInput();
        side.handleInput = () => done();
        return side;
      }),
    { layout: "left-pane" },
  );
  try {
    await flushAsyncWork();
    h.terminal.send("\x06");
    assert.equal(h.parent.hasOverlay(), true);
    const other = h.parent.showOverlay(overlay);
    h.terminal.send("\x03");
    await running;
    assert.deepEqual(h.terminal.lifecycle, ["start"]);
    assert.deepEqual(h.terminal.outputDuringInput, []);
    assert.equal(other.isFocused(), true);
    h.terminal.send("overlay");
    assert.deepEqual(overlay.inputs, ["overlay"]);
    other.hide();
    assert.equal(h.parent.hasOverlay(), false);
    assert.equal(h.parent.getFocusedComponent(), h.mainInput);
    h.terminal.send("restored");
    assert.equal(h.mainInput.text, "restored");
  } finally {
    setKeybindings(previous);
    h.outerComponent?.dispose?.();
    await running.catch(() => {});
    h.parent.stop();
  }
});

test("native manual copy wins over page up only while the split owns input", async () => {
  const h = createInputHandoffHarness(createBtwTestKeybindings("pageUp"), { fullscreenParent: true });
  const parent = h.parent as TuiAltScreen;
  const side = new ScrollableSideInput();
  let close!: () => void;
  const running = runBtwFullscreen(
    h.ctx,
    (ctx) =>
      ctx.ui.custom<void>((_tui, _theme, _keys, done) => {
        close = done;
        return side;
      }),
    { layout: "right-pane", copyOnSelect: false },
  );
  try {
    await flushAsyncWork();
    const start = side.scrollView.scrollTop;
    assert.ok(start > 0);
    h.terminal.send("\x1b[5~");
    parent.renderNow();
    assert.equal(side.scrollView.scrollTop, start);
    assert.match(parent.getScreenLines().join(""), /No selection to copy/);
    close();
    await running;
    const before = parent.viewportTop;
    h.terminal.send("\x1b[5~");
    assert.ok(parent.viewportTop < before);
  } finally {
    close?.();
    await running.catch(() => {});
    parent.stop();
  }
});

test("disposing a native split leaves a replacement layout and focus alone", async () => {
  const h = createInputHandoffHarness(createBtwTestKeybindings(), { fullscreenParent: true });
  const parent = h.parent as TuiAltScreen;
  const controller = new AbortController();
  const replacement = new MainInput();
  const running = runBtwFullscreen(h.ctx, (ctx) => ctx.ui.custom(() => new SideInput()), {
    layout: "left-pane",
    signal: controller.signal,
    canRestoreParent: () => !controller.signal.aborted,
  });
  try {
    await flushAsyncWork();
    assert.deepEqual(h.terminal.lifecycle, ["start"]);
    parent.setLayoutRoot(replacement);
    parent.setFocus(replacement);
    h.terminal.send("before ");
    assert.equal(replacement.text, "before ");
    controller.abort();
    await assert.rejects(running, /disposed/);
    assert.equal(Reflect.get(parent, "layoutRoot"), replacement);
    assert.equal(parent.getFocusedComponent(), replacement);
    h.terminal.send("new");
    assert.equal(replacement.text, "before new");
    assert.deepEqual(h.terminal.lifecycle, ["start"]);
  } finally {
    controller.abort();
    await running.catch(() => {});
    parent.stop();
  }
});

test("native split keeps trailing side input out of Main while the next page loads", async () => {
  const h = createInputHandoffHarness(createBtwTestKeybindings(), { fullscreenParent: true });
  const pending = Promise.withResolvers<void>();
  const running = runBtwFullscreen(
    h.ctx,
    async (ctx) => {
      await ctx.ui.custom<void>((_tui, _theme, _keys, done) => ({
        render: () => ["side"],
        invalidate() {},
        handleInput: () => done(),
      }));
      await pending.promise;
    },
    { layout: "right-pane" },
  );
  try {
    await flushAsyncWork();
    h.terminal.send("\r");
    h.terminal.send("side");
    await flushAsyncWork();
    h.terminal.send("more");
    assert.equal(h.mainInput.text, "");
    pending.resolve();
    await running;
    h.terminal.send("main");
    assert.equal(h.mainInput.text, "main");
  } finally {
    pending.resolve();
    await running.catch(() => {});
    h.parent.stop();
  }
});

test("native split restores Main after a first-frame failure and removes its input priority", async () => {
  const h = createInputHandoffHarness(createBtwTestKeybindings(), { fullscreenParent: true });
  const parent = h.parent as TuiAltScreen;
  const root = Reflect.get(parent, "layoutRoot");
  const events: string[] = [];
  const removeFirst = parent.addInputListener((data) => {
    events.push(`first:${data}`);
  });
  const removeLast = parent.addInputListener((data) => {
    events.push(`last:${data}`);
  });
  const fail = new Error("side render failed");
  let ready = false;
  try {
    await assert.rejects(
      runBtwFullscreen(
        h.ctx,
        (ctx) =>
          ctx.ui.custom(() => ({
            render() {
              throw fail;
            },
            invalidate() {},
          })),
        {
          layout: "right-pane",
          onSplitReady: () => {
            ready = true;
          },
        },
      ),
      (error) => error === fail,
    );
    assert.equal(ready, false);
    assert.deepEqual(h.terminal.lifecycle, ["start"]);
    assert.equal(Reflect.get(parent, "layoutRoot"), root);
    assert.equal(h.mainScrollView?.primary, true);
    assert.equal(parent.getFocusedComponent(), h.mainInput);
    h.terminal.send("\x03");
    assert.deepEqual(events, ["first:\x03", "last:\x03"]);
  } finally {
    removeFirst();
    removeLast();
    parent.stop();
  }
});

test.each(
  ([false, true] as const).flatMap((fullscreenParent) =>
    (["fullscreen", "left-pane", "right-pane"] as const).map((layout) => ({ fullscreenParent, layout })),
  ),
)(
  "dedicated handoff drains before transferring a $layout workspace with fullscreen parent=$fullscreenParent",
  async ({ fullscreenParent, layout }) => {
    const harness = createInputHandoffHarness(createBtwTestKeybindings(), { fullscreenParent });
    if (fullscreenParent && layout !== "fullscreen")
      Object.defineProperty(harness.parent, "getCopyOnSelect", { value: undefined });
    harness.terminal.deferDrain();
    let closeSide: (() => void) | undefined;
    let running: Promise<string> | undefined;
    const removeEntryListener = harness.parent.addInputListener((data) => {
      if (data !== "open") return undefined;
      running = runBtwFullscreen(
        harness.ctx,
        (ctx) =>
          ctx.ui.custom<string>((_tui, _theme, _keys, done) => {
            closeSide = () => done("closed");
            return new SideInput();
          }),
        { layout },
      );
      return { consume: true };
    });
    try {
      harness.terminal.send("open");
      assert.deepEqual(harness.terminal.lifecycle, ["start"]);
      assert.equal(harness.terminal.drainCallCount, 0);
      await waitForCondition(() => harness.terminal.drainCallCount === 1, "entry drain did not start");
      assert.deepEqual([closeSide], [undefined]);
      assert.deepEqual(harness.terminal.lifecycle, ["start"]);
      assert.deepEqual(harness.terminal.lifecycleDuringInput, []);

      harness.terminal.resolveDrain();
      await waitForCondition(() => closeSide !== undefined, "side UI did not mount after entry drain");
      assert.deepEqual(harness.terminal.lifecycle, ["start", "stop", "start"]);
      closeSide?.();
      assert.equal(await running, "closed");
      assert.equal(harness.terminal.drainCallCount, 2);
      assert.deepEqual(harness.terminal.lifecycle, ["start", "stop", "start", "stop", "start"]);
      assert.deepEqual(
        harness.terminal.events,
        ["start", "drain", "stop", "start", "drain", "stop", "start"].map((name) => ({ name, depth: 0 })),
      );
      assert.deepEqual(harness.terminal.lifecycleDuringInput, []);
      harness.terminal.send("restored");
      assert.equal(harness.mainInput.text, "restored");
    } finally {
      removeEntryListener();
      harness.terminal.resolveDrain();
      closeSide?.();
      await running?.catch(() => undefined);
      harness.parent.stop();
    }
  },
);

test.each(["abort", "dispose", "replacement", "shutdown"] as const)(
  "%s during entry joins drain without creating a stale BTW flow",
  async (cancellation) => {
    const harness = createInputHandoffHarness();
    harness.terminal.deferDrain();
    const owner = new AbortController();
    let restoreAllowed = true;
    let runCalled = false;
    let settled = false;
    const running = runBtwFullscreen(
      harness.ctx,
      async () => {
        runCalled = true;
        return "unexpected";
      },
      { signal: owner.signal, canRestoreParent: () => restoreAllowed },
    );
    const rejected = assert.rejects(running, /disposed/u).then(() => {
      settled = true;
    });
    try {
      await waitForCondition(() => harness.terminal.drainCallCount === 1, "entry drain did not start");
      if (cancellation === "replacement" || cancellation === "shutdown") restoreAllowed = false;
      if (cancellation === "dispose") {
        harness.outerComponent?.dispose?.();
        harness.outerComponent?.dispose?.();
      } else if (cancellation !== "replacement") owner.abort();
      await flushAsyncWork();
      assert.equal(settled, false);
      assert.equal(runCalled, false);
      assert.deepEqual(harness.terminal.lifecycle, ["start"]);
      harness.terminal.resolveDrain();
      await rejected;
      assert.equal(runCalled, false);
      assert.equal(harness.terminal.drainCallCount, 1);
      assert.deepEqual(harness.terminal.lifecycle, restoreAllowed ? ["start", "stop", "start"] : ["start", "stop"]);
      assert.deepEqual(harness.terminal.lifecycleDuringInput, []);
      if (restoreAllowed) {
        harness.terminal.send("restored");
        assert.equal(harness.mainInput.text, "restored");
      }
    } finally {
      harness.terminal.resolveDrain();
      owner.abort();
      await rejected;
      harness.parent.stop();
    }
  },
);

test.each(["before entry", "during Kit loading"] as const)(
  "cancellation %s leaves the active parent terminal untouched",
  async (timing) => {
    const harness = createInputHandoffHarness();
    const owner = new AbortController();
    if (timing === "before entry") owner.abort();
    let runCalled = false;
    const running = runBtwFullscreen(
      harness.ctx,
      async () => {
        runCalled = true;
      },
      { signal: owner.signal },
    );
    if (timing === "during Kit loading") owner.abort();
    try {
      await assert.rejects(running, /disposed/u);
      assert.equal(runCalled, false);
      assert.equal(harness.outerComponent, undefined);
      assert.equal(harness.terminal.drainCallCount, 0);
      assert.deepEqual(harness.terminal.lifecycle, ["start"]);
      harness.terminal.send("untouched");
      assert.equal(harness.mainInput.text, "untouched");
    } finally {
      harness.parent.stop();
    }
  },
);

test("a failed entry drain restores parent keyboard ownership before reporting the error", async () => {
  const harness = createInputHandoffHarness();
  harness.terminal.deferDrain();
  let runCalled = false;
  const running = runBtwFullscreen(harness.ctx, async () => {
    runCalled = true;
  });
  const rejected = assert.rejects(running, /entry drain failed/u);
  try {
    await waitForCondition(() => harness.terminal.drainCallCount === 1, "entry drain did not start");
    harness.terminal.rejectDrain(new Error("entry drain failed"));
    await rejected;
    assert.equal(runCalled, false);
    assert.deepEqual(harness.terminal.lifecycle, ["start", "stop", "start"]);
    harness.terminal.send("restored");
    assert.equal(harness.mainInput.text, "restored");
  } finally {
    harness.terminal.resolveDrain();
    await rejected;
    harness.parent.stop();
  }
});

test("Ctrl+C waits for terminal input drain before restoring the parent", async () => {
  const harness = createInputHandoffHarness();
  let mounted = false;
  let sideCancelCount = 0;
  let settled = false;
  const running = runBtwFullscreen(harness.ctx, (ctx) =>
    ctx.ui.custom<"closed">((_tui, _theme, _keybindings, done) => ({
      focused: false,
      render: () => {
        mounted = true;
        return ["side thread"];
      },
      handleInput(data: string) {
        if (data !== "\u0003") return;
        sideCancelCount += 1;
        done("closed");
      },
      invalidate() {},
    })),
  );
  void running.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  try {
    await waitForCondition(() => mounted, "side UI did not mount before cancellation");
    assert.equal(harness.terminal.drainCallCount, 1);
    harness.terminal.deferDrain();
    const lifecycleBeforeCancel = harness.terminal.lifecycle.length;

    harness.terminal.send("\u0003");

    assert.equal(sideCancelCount, 1);
    await waitForCondition(() => harness.terminal.drainCallCount === 2, "exit drain did not start");
    assert.equal(harness.terminal.drainCallCount, 2);
    assert.equal(settled, false);
    assert.equal(harness.terminal.lifecycle.length, lifecycleBeforeCancel);

    harness.terminal.send("\u0003");
    await Promise.resolve();
    assert.equal(sideCancelCount, 1);
    assert.equal(harness.terminal.drainCallCount, 2);
    assert.equal(harness.terminal.lifecycle.length, lifecycleBeforeCancel);

    harness.terminal.resolveDrain();

    assert.equal(await running, "closed");
    assert.deepEqual(harness.terminal.lifecycle.slice(lifecycleBeforeCancel), ["stop", "start"]);
  } finally {
    harness.terminal.resolveDrain();
    await running.catch(() => undefined);
    harness.parent.stop();
  }
});

test("a drainInput failure still restores the parent once and propagates", async () => {
  const harness = createInputHandoffHarness();
  let mounted = false;
  const running = runBtwFullscreen(harness.ctx, (ctx) =>
    ctx.ui.custom<"closed">((_tui, _theme, _keybindings, done) => ({
      focused: false,
      render: () => {
        mounted = true;
        return ["side thread"];
      },
      handleInput(data: string) {
        if (data === "\u0003") done("closed");
      },
      invalidate() {},
    })),
  );
  try {
    await waitForCondition(() => mounted, "side UI did not mount before cancellation");
    assert.equal(harness.terminal.drainCallCount, 1);
    harness.terminal.deferDrain();
    const lifecycleBeforeCancel = harness.terminal.lifecycle.length;

    harness.terminal.send("\u0003");
    await waitForCondition(() => harness.terminal.drainCallCount === 2, "exit drain did not start");

    assert.equal(harness.terminal.drainCallCount, 2);
    assert.equal(harness.terminal.lifecycle.length, lifecycleBeforeCancel);
    harness.terminal.rejectDrain(new Error("input drain failed"));

    await assert.rejects(running, /input drain failed/u);
    assert.deepEqual(harness.terminal.lifecycle.slice(lifecycleBeforeCancel), ["stop", "start"]);
  } finally {
    harness.terminal.resolveDrain();
    await running.catch(() => undefined);
    harness.parent.stop();
  }
});

test("Ctrl+C restores a fullscreen parent only after input dispatch unwinds", async () => {
  const harness = createInputHandoffHarness(createBtwTestKeybindings(), {
    editorText: "main draft",
    fullscreenParent: true,
  });
  const existingOverlay = harness.parent.showOverlay(
    {
      render: () => ["existing overlay"],
      invalidate() {},
    },
    { nonCapturing: true },
  );
  let sideCancelCount = 0;
  try {
    const running = runBtwFullscreen(harness.ctx, (ctx) =>
      ctx.ui.custom<"closed">((_tui, _theme, _keybindings, done) => ({
        focused: false,
        render: () => ["side thread"],
        handleInput(data: string) {
          if (data !== "\u0003") return;
          sideCancelCount += 1;
          done("closed");
        },
        invalidate() {},
      })),
    );
    await flushAsyncWork();
    const lifecycleBeforeCancel = harness.terminal.lifecycle.length;

    harness.terminal.send("\u0003");
    harness.terminal.send("\u0003");

    assert.equal(sideCancelCount, 1);
    assert.deepEqual(harness.terminal.lifecycleDuringInput, []);
    assert.deepEqual(harness.terminal.outputDuringInput, []);
    assert.equal(harness.terminal.lifecycle.length, lifecycleBeforeCancel);

    await Promise.resolve();
    assert.equal(await running, "closed");
    harness.terminal.send("x");
    assert.equal(harness.mainInput.text, "main draftx");
    assert.equal(existingOverlay.isHidden(), false);
    assert.equal(harness.parent.hasOverlay(), true);
    assert.deepEqual(harness.terminal.lifecycle.slice(lifecycleBeforeCancel), ["stop", "start"]);

    const parent = harness.parent as TuiAltScreen;
    parent.renderNow(true);
    const beforeWheel = parent.viewportTop;
    assert.ok(beforeWheel > 0);
    harness.terminal.send("\u001b[<64;1;1M");
    parent.renderNow(true);
    assert.ok(parent.viewportTop < beforeWheel);
  } finally {
    existingOverlay.hide();
    harness.parent.stop();
  }
});

test("a deferred hard-cancel stop failure still restores parent input once", async () => {
  const harness = createInputHandoffHarness();
  const running = runBtwFullscreen(harness.ctx, (ctx) =>
    ctx.ui.custom<"closed">((_tui, _theme, _keybindings, done) => ({
      focused: false,
      render: () => ["side thread"],
      handleInput(data: string) {
        if (data === "\u0003") done("closed");
      },
      invalidate() {},
    })),
  );
  try {
    await flushAsyncWork();
    const lifecycleBeforeCancel = harness.terminal.lifecycle.length;
    harness.terminal.failNextStop(new Error("fullscreen stop failed"));

    harness.terminal.send("\u0003");

    assert.deepEqual(harness.terminal.lifecycleDuringInput, []);
    await assert.rejects(running, /fullscreen stop failed/u);
    assert.deepEqual(harness.terminal.lifecycle.slice(lifecycleBeforeCancel), ["stop", "start"]);
    harness.terminal.send("x");
    assert.equal(harness.mainInput.text, "x");
  } finally {
    harness.parent.stop();
  }
});

test("deferred restoration retains each physical cleanup error and does not retry parent start", async () => {
  const overlayError = new Error("overlay hide failed");
  const startError = new Error("parent start failed");
  const harness = createHarness({
    parentOverlayHideError: overlayError,
    parentStartError: startError,
  });
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((_tui, _theme, _keybindings, done) => ({
        render: () => ["side thread"],
        handleInput(data: string) {
          if (data === "\u0003") done("closed");
        },
        invalidate() {},
        dispose() {
          harness.events.push("component.dispose");
        },
      })),
    {},
    { createTui: harness.createTui },
  );
  await flushAsyncWork();

  harness.input("\u0003");

  await assert.rejects(running, (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(error.errors, [overlayError, startError]);
    return true;
  });
  assert.equal(harness.events.filter((event) => event === "fullscreen.stop:true").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
  assert.equal(harness.events.filter((event) => event === "component.dispose").length, 1);
});

function assertErrorCauses(actual: unknown, expected: unknown): void {
  if (!Array.isArray(expected)) {
    assert.equal(actual, expected);
    return;
  }
  assert.ok(actual instanceof AggregateError);
  assert.equal(actual.errors.length, expected.length);
  expected.forEach((cause, index) => {
    assertErrorCauses(actual.errors[index], cause);
  });
}

test.each([
  ["stop", true, false, false],
  ["overlay", false, true, false],
  ["restart", false, false, true],
  ["all physical cleanup", true, true, true],
] as const)(
  "local listener cleanup does not hide %s failures after hard cancellation",
  async (_label, stop, overlay, restart) => {
    const localError = new Error("listener cleanup failed");
    const stopError = new Error("fullscreen stop failed");
    const overlayError = new Error("overlay hide failed");
    const startError = new Error("parent start failed");
    const physicalErrors = [stop ? stopError : [], overlay ? overlayError : [], restart ? startError : []].flat();
    const harness = createHarness({
      hardCancelRemoveError: localError,
      ...(stop ? { fullscreenStopError: stopError } : {}),
      ...(overlay ? { parentOverlayHideError: overlayError } : {}),
      ...(restart ? { parentStartError: startError } : {}),
    });
    const running = runBtwFullscreen(
      harness.ctx,
      (ctx) =>
        ctx.ui.custom<"closed">((_tui, _theme, _keys, done) => ({
          render: () => ["side"],
          invalidate() {},
          handleInput(data: string) {
            if (data === "\u0003") done("closed");
          },
        })),
      {},
      { createTui: harness.createTui },
    );
    await flushAsyncWork();
    harness.input("\u0003");

    await assert.rejects(running, (error: unknown) => {
      assertErrorCauses(error, [localError, physicalErrors.length === 1 ? physicalErrors[0] : physicalErrors]);
      return true;
    });
    assert.equal(harness.events.filter((event) => event === "fullscreen.stop:true").length, 1);
    assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
  },
);

test("flow, local cleanup, and physical restoration failures retain their ordered causes", async () => {
  const flowError = new Error("flow failed");
  const localError = new Error("listener cleanup failed");
  const stopError = new Error("fullscreen stop failed");
  const overlayError = new Error("overlay hide failed");
  const startError = new Error("parent start failed");
  const harness = createHarness({
    hardCancelRemoveError: localError,
    fullscreenStopError: stopError,
    parentOverlayHideError: overlayError,
    parentStartError: startError,
  });
  await assert.rejects(
    runBtwFullscreen(
      harness.ctx,
      async () => {
        throw flowError;
      },
      {},
      { createTui: harness.createTui },
    ),
    (error: unknown) => {
      assertErrorCauses(error, [flowError, localError, [stopError, overlayError, startError]]);
      return true;
    },
  );
});

test("an original aggregate that already contains nested cleanup causes keeps its identity", async () => {
  const localError = new Error("listener cleanup failed");
  const stopError = new Error("fullscreen stop failed");
  const original = new AggregateError(
    [new Error("flow failed"), new AggregateError([localError, stopError], "existing cleanup")],
    "original flow aggregate",
  );
  const harness = createHarness({ hardCancelRemoveError: localError, fullscreenStopError: stopError });
  await assert.rejects(
    runBtwFullscreen(
      harness.ctx,
      async () => {
        throw original;
      },
      {},
      { createTui: harness.createTui },
    ),
    (error: unknown) => {
      assert.equal(error, original);
      return true;
    },
  );
});

test("partially repeated physical aggregates add only their distinct causes in order", async () => {
  const repeatedError = new Error("same message");
  const distinctError = new Error("same message");
  const startError = new Error("parent start failed");
  const original = new AggregateError([new Error("flow failed"), repeatedError], "original flow aggregate");
  const harness = createHarness({
    hardCancelRemoveError: repeatedError,
    fullscreenStopError: repeatedError,
    parentOverlayHideError: distinctError,
    parentStartError: startError,
  });
  await assert.rejects(
    runBtwFullscreen(
      harness.ctx,
      async () => {
        throw original;
      },
      {},
      { createTui: harness.createTui },
    ),
    (error: unknown) => {
      assertErrorCauses(error, [original, distinctError, startError]);
      return true;
    },
  );
});

test.each([undefined, null, 0, "", new Error("direct cleanup message")])(
  "a single cleanup failure retains its thrown value: %j",
  async (cleanupError) => {
    const harness = createHarness({ hardCancelRemoveError: cleanupError });
    await assert.rejects(
      runBtwFullscreen(harness.ctx, async () => "done", {}, { createTui: harness.createTui }),
      (error: unknown) => {
        assert.equal(error, cleanupError);
        return true;
      },
    );
  },
);

test("custom UI mount failure retains every local cleanup cause before physical restoration", async () => {
  const mountError = new Error("mount failed");
  const listenerError = new Error("listener removal failed");
  const viewportError = new Error("viewport reset failed");
  const disposeError = new Error("component disposal failed");
  const stopError = new Error("fullscreen stop failed");
  const harness = createHarness({
    layoutMountError: mountError,
    hardCancelRemoveError: listenerError,
    viewportResetError: viewportError,
    fullscreenStopError: stopError,
  });
  await assert.rejects(
    runBtwFullscreen(
      harness.ctx,
      (ctx) =>
        ctx.ui.custom(() => ({
          render: () => ["side"],
          invalidate() {},
          dispose() {
            throw disposeError;
          },
        })),
      { layout: "left-pane" },
      { createTui: harness.createTui },
    ),
    (error: unknown) => {
      assertErrorCauses(error, [[mountError, [listenerError, viewportError]], disposeError, stopError]);
      return true;
    },
  );
  assert.equal(harness.events.filter((event) => event === "fullscreen.layout.clear").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
});

test("deferred listener cleanup failure restores the parent and propagates", async () => {
  const harness = createHarness({
    hardCancelRemoveError: new Error("listener cleanup failed"),
  });
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((_tui, _theme, _keybindings, done) => ({
        render: () => ["side thread"],
        handleInput(data: string) {
          if (data === "\u0003") done("closed");
        },
        invalidate() {},
        dispose() {},
      })),
    {},
    { createTui: harness.createTui },
  );
  await flushAsyncWork();

  harness.input("\u0003");

  await assert.rejects(running, /listener cleanup failed/u);
  assert.equal(harness.events.filter((event) => event === "fullscreen.stop:true").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.renderNow:false").length, 1);
});

test("Ctrl+C hands input back without closing another parent overlay", async () => {
  const harness = createInputHandoffHarness();
  const existingOverlay = harness.parent.showOverlay(
    {
      render: () => ["existing overlay"],
      invalidate() {},
    },
    { nonCapturing: true },
  );
  try {
    const running = runBtwFullscreen(harness.ctx, (ctx) =>
      ctx.ui.custom<"closed">((_tui, _theme, _keybindings, done) => ({
        focused: false,
        render: () => ["side thread"],
        handleInput(data: string) {
          if (data === "\u0003") done("closed");
        },
        invalidate() {},
      })),
    );
    await flushAsyncWork();

    harness.terminal.send("\u0003");
    await Promise.resolve();

    assert.equal(await running, "closed");
    harness.terminal.send("x");
    assert.equal(harness.mainInput.text, "x");
    assert.equal(harness.parent.hasOverlay(), true);
  } finally {
    existingOverlay.hide();
    harness.parent.stop();
  }
});

test("Ctrl+C cancels the side flow when transcript search owns focus", async () => {
  const harness = createInputHandoffHarness();
  const ctrlShiftF = "\u001b[102;6u";
  let sideTui: TUI | undefined;
  let closeSide: (() => void) | undefined;
  let settled = false;
  const running = runBtwFullscreen(harness.ctx, (ctx) =>
    ctx.ui.custom<"closed">((tui, _theme, _keybindings, done) => {
      sideTui = tui;
      closeSide = () => done("closed");
      return {
        focused: false,
        render: () => ["side thread"],
        invalidate() {},
      };
    }),
  );
  const observed = running.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  try {
    await flushAsyncWork();
    assert.ok(sideTui);

    harness.terminal.send(ctrlShiftF);
    assert.equal(sideTui.hasOverlay(), true);
    harness.terminal.send("\u0003");
    await Promise.resolve();
    await observed;
    harness.terminal.send("x");
    await flushAsyncWork();

    assert.equal(settled, true);
    assert.equal(harness.mainInput.text, "x");
  } finally {
    closeSide?.();
    await observed;
    harness.parent.stop();
  }
});

test("Ctrl+C hard-cancels the side root before a remapped search close", async (t) => {
  const previousKeybindings = getKeybindings();
  t.onTestFinished(() => setKeybindings(previousKeybindings));
  setKeybindings(
    new KeybindingsManager(TUI_KEYBINDINGS, {
      "tui.altScreen.searchClose": "ctrl+c",
    }),
  );
  const harness = createInputHandoffHarness();
  let sideTui: TUI | undefined;
  let closeSide: (() => void) | undefined;
  let sideCancelCount = 0;
  const running = runBtwFullscreen(harness.ctx, (ctx) =>
    ctx.ui.custom<"closed">((tui, _theme, _keybindings, done) => {
      sideTui = tui;
      closeSide = () => done("closed");
      return {
        focused: false,
        render: () => ["side thread"],
        handleInput(data: string) {
          if (data !== "\u0003") return;
          sideCancelCount += 1;
          done("closed");
        },
        invalidate() {},
      };
    }),
  );
  try {
    await flushAsyncWork();
    assert.ok(sideTui);
    const searchableTui = sideTui as TUI & {
      isOverlayFocused(): boolean;
    };
    harness.terminal.send("\u001b[102;6u");
    assert.equal(searchableTui.isOverlayFocused(), true);

    harness.terminal.send("\u0003");
    await Promise.resolve();

    assert.equal(sideCancelCount, 1);
    assert.equal(await running, "closed");
    harness.terminal.send("x");
    assert.equal(harness.mainInput.text, "x");
  } finally {
    closeSide?.();
    await running.catch(() => undefined);
    harness.parent.stop();
  }
});

test("default fullscreen enables application-owned mouse selection and restores terminal modes", async () => {
  const writes: string[] = [];
  let outerDone: ((value: unknown) => void) | undefined;
  const terminal = {
    columns: 80,
    rows: 24,
    start() {},
    stop() {},
    write(data: string) {
      writes.push(data);
    },
    hideCursor() {},
    showCursor() {},
  } as never;
  const parent = {
    mode: "regular",
    terminal,
    getShowHardwareCursor: () => false,
    stop() {},
    start() {},
    renderNow() {},
    requestRender() {},
  } as unknown as TUI;
  let editorText = "main draft";
  const ctx = {
    ui: {
      custom: async (factory: (...args: never[]) => FakeComponent) => {
        const result = new Promise<unknown>((resolve) => {
          outerDone = resolve;
        });
        factory(
          parent as never,
          { fg: (_color: string, text: string) => text } as never,
          createBtwTestKeybindings() as never,
          ((value: unknown) => outerDone?.(value)) as never,
        );
        return result;
      },
      getEditorText: () => editorText,
      setEditorText: (value: string) => {
        editorText = value;
      },
    },
  } as never;

  assert.equal(
    await runBtwFullscreen(ctx, (fullscreenCtx) =>
      fullscreenCtx.ui.custom((_tui, _theme, _keys, done) => immediateComponent(done, [])),
    ),
    "side result",
  );
  const output = writes.join("");
  for (const sequence of ["\u001b[?1049h", "\u001b[?1002h", "\u001b[?1006h"]) {
    assert.equal(output.includes(sequence), true, `missing enable sequence ${JSON.stringify(sequence)}`);
  }
  for (const sequence of ["\u001b[?1006l", "\u001b[?1002l", "\u001b[?1049l"]) {
    assert.equal(output.includes(sequence), true, `missing cleanup sequence ${JSON.stringify(sequence)}`);
  }
});

test("fullscreen also copies mouse selections when automatic copying is explicitly enabled", async () => {
  const copied: string[] = [];
  const { running, closeSide } = await startClipboardSelection(
    async (text) => {
      copied.push(text);
    },
    { copyOnSelect: true },
  );
  await flushAsyncWork();
  assert.deepEqual(copied, ["copy me"]);
  closeSide();
  assert.equal(await running, "closed");
});

test.each([
  {
    name: "successful host copy",
    copy: async (text: string) => {
      assert.equal(text, "copy me");
    },
    feedback: "Copied!",
  },
  {
    name: "synchronous host failure",
    copy: (_text: string): Promise<void> => {
      throw new Error("clipboard unavailable");
    },
    feedback: "clipboard unavailable",
  },
  {
    name: "rejected host copy",
    copy: async (_text: string) => {
      throw new Error("clipboard rejected");
    },
    feedback: "clipboard rejected",
  },
])("default fullscreen reports $name and restores its parent", async ({ copy, feedback }) => {
  const { harness, running, sideTui, closeSide } = await startClipboardSelection(copy);
  await flushAsyncWork();
  sideTui.renderNow(true);
  const outputBeforeClose = harness.writes.join("");
  assert.equal(outputBeforeClose.includes("\u001b]52;"), false);
  assert.equal(outputBeforeClose.includes(feedback), true);
  closeSide();

  assert.equal(await running, "closed");
  assert.deepEqual(harness.events, ["parent.stop:true", "parent.start", "parent.renderNow:false"]);
});

test("manual fullscreen retains a selection and copies it through a non-default injected binding", async () => {
  const copied: string[] = [];
  const { harness, running, sideTui, closeSide, copyInput } = await startClipboardSelection(
    async (text) => {
      copied.push(text);
    },
    { copyOnSelect: false, copyBinding: "ctrl+x" },
  );
  await flushAsyncWork();
  assert.deepEqual(copied, []);
  assert.equal((sideTui as TUI & { hasActiveSelection(): boolean }).hasActiveSelection(), true);

  harness.input(copyInput);
  await flushAsyncWork();
  sideTui.renderNow(true);
  assert.deepEqual(copied, ["copy me"]);
  assert.equal(harness.writes.join("").includes("Copied!"), true);
  closeSide();
  assert.equal(await running, "closed");
});

test("manual fullscreen prioritizes its copy binding over a conflicting viewport shortcut", async () => {
  let copyCalls = 0;
  const { harness, running, closeSide, copyInput } = await startClipboardSelection(
    async () => {
      copyCalls += 1;
    },
    { copyOnSelect: false, copyBinding: "pageUp" },
  );

  harness.input(copyInput);
  await flushAsyncWork();
  assert.equal(copyCalls, 1);
  closeSide();
  assert.equal(await running, "closed");
});

test("manual fullscreen defers a printable copy binding while transcript search owns focus", async () => {
  let copyCalls = 0;
  const { harness, running, sideTui, closeSide, copyInput } = await startClipboardSelection(
    async () => {
      copyCalls += 1;
    },
    { copyOnSelect: false, copyBinding: "x" },
  );
  const searchableTui = sideTui as TUI & { hasFocusedOverlay(): boolean };

  harness.input("\u001b[102;6u");
  assert.equal(searchableTui.hasFocusedOverlay(), true);
  harness.writes.length = 0;
  harness.input(copyInput);
  await flushAsyncWork();
  sideTui.renderNow(true);
  assert.equal(copyCalls, 0);
  assert.match(stripVTControlCharacters(harness.writes.join("")), /x\s+No matches/u);
  closeSide();
  assert.equal(await running, "closed");
});

test("manual fullscreen forwards split bracketed paste containing the copy binding", async () => {
  let copyCalls = 0;
  const receivedInput: string[] = [];
  const { harness, running, closeSide, copyInput } = await startClipboardSelection(
    async () => {
      copyCalls += 1;
    },
    {
      copyOnSelect: false,
      copyBinding: "ctrl+x",
      select: false,
      onInput: (data) => receivedInput.push(data),
    },
  );

  const chunks = ["\x1b[200~", copyInput, "pasted", "\x1b[201~", "\x1b[20", "0~", copyInput, "\x1b[201", "~"];
  for (const chunk of chunks) harness.input(chunk);
  await flushAsyncWork();
  assert.equal(copyCalls, 0);
  assert.deepEqual(receivedInput, chunks);
  harness.input(copyInput);
  assert.deepEqual(receivedInput, chunks, "manual copy resumes on the next key");
  closeSide();
  assert.equal(await running, "closed");
});

test("manual fullscreen reports no selection without using another copy source", async () => {
  let copyCalls = 0;
  const { harness, running, sideTui, closeSide, copyInput } = await startClipboardSelection(
    async () => {
      copyCalls += 1;
    },
    { copyOnSelect: false, copyBinding: "ctrl+x", select: false },
  );

  harness.input(copyInput);
  await flushAsyncWork();
  sideTui.renderNow(true);
  assert.equal(copyCalls, 0);
  assert.equal(harness.writes.join("").includes("No selection to copy"), true);
  closeSide();
  assert.equal(await running, "closed");
});

test("manual fullscreen contains clipboard failure and reports it", async () => {
  const { harness, running, sideTui, closeSide, copyInput } = await startClipboardSelection(
    async () => {
      throw new Error("clipboard unavailable");
    },
    { copyOnSelect: false },
  );

  harness.input(copyInput);
  await flushAsyncWork();
  sideTui.renderNow(true);
  assert.equal(harness.writes.join("").includes("clipboard unavailable"), true);
  closeSide();
  assert.equal(await running, "closed");
});

test("manual fullscreen fails safely when Pi lacks manual selection APIs", async () => {
  const harness = createNativeFullscreenHarness();
  let runCalled = false;
  await assert.rejects(
    runBtwFullscreen(
      harness.ctx,
      async () => {
        runCalled = true;
        return "unused";
      },
      { copyOnSelect: false },
      { manualSelectionCopySupported: false },
    ),
    /update Pi or enable automatic selection copying/i,
  );
  assert.equal(runCalled, false);
  assert.deepEqual(harness.events, ["parent.stop:true", "parent.start", "parent.renderNow:false"]);
});

test("manual fullscreen ignores a release event for the configured copy binding", async () => {
  let copyCalls = 0;
  const { harness, running, closeSide, copyInput } = await startClipboardSelection(
    async () => {
      copyCalls += 1;
    },
    { copyOnSelect: false, copyBinding: "ctrl+x" },
  );

  harness.input("\u001b[120;5:3u");
  await flushAsyncWork();
  assert.equal(copyCalls, 0);
  harness.input(copyInput);
  await flushAsyncWork();
  assert.equal(copyCalls, 1);
  closeSide();
  assert.equal(await running, "closed");
});

test("Ctrl+C preempts a conflicting manual-copy binding and restores next-event parent input", async () => {
  const keybindings = createBtwTestKeybindings("ctrl+c");
  const harness = createInputHandoffHarness(keybindings);
  let sideTui: TUI | undefined;
  let copyCalls = 0;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((tui, _theme, _keys, done) => {
        sideTui = tui;
        return {
          focused: false,
          render: () => ["copy me"],
          handleInput(data: string) {
            if (data === "\u0003") done("closed");
          },
          invalidate() {},
        };
      }),
    { copyOnSelect: false },
    {
      copyToClipboard: async () => {
        copyCalls += 1;
      },
    },
  );
  try {
    await flushAsyncWork();
    assert.ok(sideTui);
    sideTui.renderNow(true);
    harness.terminal.send("\u001b[<0;1;1M");
    harness.terminal.send("\u001b[<0;7;1m");
    assert.equal((sideTui as TUI & { hasActiveSelection(): boolean }).hasActiveSelection(), true);

    harness.terminal.send(inputForCopyBinding(keybindings));
    await Promise.resolve();

    assert.equal(await running, "closed");
    harness.terminal.send("x");
    assert.equal(copyCalls, 0);
    assert.equal(harness.mainInput.text, "x");
  } finally {
    await running.catch(() => undefined);
    harness.parent.stop();
  }
});

test.each(["resolve", "reject"] as const)(
  "a host clipboard promise may %s after close without blocking restoration or rejecting outward",
  async (settlement) => {
    let settleCopy: ((settlement: "resolve" | "reject") => void) | undefined;
    const copy = () =>
      new Promise<void>((resolve, reject) => {
        settleCopy = (result) => {
          if (result === "resolve") resolve();
          else reject(new Error("late clipboard failure"));
        };
      });
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => unhandled.push(error);
    process.on("unhandledRejection", onUnhandled);
    try {
      const { harness, running, closeSide, copyInput } = await startClipboardSelection(copy, {
        copyOnSelect: false,
      });
      await flushAsyncWork();
      assert.equal(Boolean(settleCopy), false);
      harness.input(copyInput);
      await flushAsyncWork();
      assert.ok(settleCopy);
      closeSide();
      assert.equal(await running, "closed");
      assert.deepEqual(harness.events, ["parent.stop:true", "parent.start", "parent.renderNow:false"]);

      settleCopy(settlement);
      await flushAsyncWork();
      assert.deepEqual(unhandled, []);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  },
);

test("disposal restores the parent while a clipboard copy is pending and contains its late rejection", async () => {
  let rejectCopy: ((error: Error) => void) | undefined;
  const copy = () =>
    new Promise<void>((_resolve, reject) => {
      rejectCopy = reject;
    });
  const unhandled: unknown[] = [];
  const onUnhandled = (error: unknown) => unhandled.push(error);
  process.on("unhandledRejection", onUnhandled);
  try {
    const { harness, running, copyInput } = await startClipboardSelection(copy, {
      copyOnSelect: false,
    });
    await flushAsyncWork();
    assert.equal(Boolean(rejectCopy), false);
    harness.input(copyInput);
    await flushAsyncWork();
    assert.ok(rejectCopy);
    assert.ok(harness.outerComponent);
    harness.outerComponent.dispose();
    await assert.rejects(running, /dedicated pi-btw UI was disposed/i);
    assert.deepEqual(harness.events, ["parent.stop:true", "parent.start", "parent.renderNow:false"]);

    rejectCopy(new Error("clipboard rejected after disposal"));
    await flushAsyncWork();
    assert.deepEqual(unhandled, []);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("default fullscreen activates OSC-8 links through the configured URL opener", async () => {
  let handleInput: ((data: string) => void) | undefined;
  const terminal = {
    columns: 80,
    rows: 24,
    start(onInput: (data: string) => void) {
      handleInput = onInput;
    },
    stop() {},
    write() {},
    hideCursor() {},
    showCursor() {},
  } as never;
  const parent = {
    mode: "regular",
    terminal,
    getShowHardwareCursor: () => false,
    stop() {},
    start() {},
    renderNow() {},
    requestRender() {},
  } as unknown as TUI;
  let outerDone: ((value: unknown) => void) | undefined;
  let editorText = "main draft";
  const ctx = {
    ui: {
      custom: async (factory: (...args: never[]) => FakeComponent) => {
        const result = new Promise<unknown>((resolve) => {
          outerDone = resolve;
        });
        factory(
          parent as never,
          { fg: (_color: string, text: string) => text } as never,
          createBtwTestKeybindings() as never,
          ((value: unknown) => outerDone?.(value)) as never,
        );
        return result;
      },
      getEditorText: () => editorText,
      setEditorText: (value: string) => {
        editorText = value;
      },
    },
  } as never;
  const url = "https://example.com/docs";
  const opened: string[] = [];
  let sideTui: TUI | undefined;
  let closeSide: (() => void) | undefined;
  const running = runBtwFullscreen(
    ctx,
    (fullscreenCtx) =>
      fullscreenCtx.ui.custom<"closed">((tui, _theme, _keys, done) => {
        sideTui = tui;
        closeSide = () => done("closed");
        return {
          render: () => [`\u001b]8;;${url}\u0007documentation\u001b]8;;\u0007`],
          invalidate() {},
          dispose() {},
        };
      }),
    {},
    { openUrl: (target: string) => opened.push(target) },
  );
  await flushAsyncWork();
  assert.ok(sideTui);
  assert.ok(handleInput);
  assert.ok(closeSide);
  sideTui.renderNow(true);
  handleInput("\u001b[<0;1;1M");
  handleInput("\u001b[<0;1;1m");
  const openedBeforeClose = [...opened];
  closeSide();

  assert.equal(await running, "closed");
  assert.deepEqual(openedBeforeClose, [url]);
});

test.each(["left-pane", "right-pane"] as const)(
  "native %s keyboard transfer selects the active editor and viewport",
  async (layout) => {
    const keys = createBtwTestKeybindings();
    const previous = getKeybindings();
    setKeybindings(keys);
    const harness = createInputHandoffHarness(keys, { fullscreenParent: true });
    harness.terminal.columns = 120;
    const side = new ScrollableSideInput();
    let sideTui!: TUI;
    let close!: () => void;
    const running = runBtwFullscreen(
      harness.ctx,
      (ctx) =>
        ctx.ui.custom<"closed">((tui, _theme, _keys, done) => {
          sideTui = tui;
          close = () => done("closed");
          return side;
        }),
      { layout, keybindings: { switchPane: "f9" } },
    );
    try {
      await flushAsyncWork();
      sideTui.renderNow(true);
      assert.equal(side.scrollView.primary, true);
      const sideTop = side.scrollView.scrollTop;
      harness.terminal.send("\u001b[20~");
      sideTui.renderNow(true);
      assert.equal(harness.mainInput.focused, true);
      assert.equal(harness.mainScrollView?.primary, true);
      assert.equal(side.scrollView.primary, false);
      harness.terminal.send("main");
      assert.equal(harness.mainInput.text, "main");
      harness.terminal.send("\u001b[1;5H");
      assert.equal(harness.mainScrollView?.scrollTop, 0);
      assert.equal(side.scrollView.scrollTop, sideTop);
      const overlay = sideTui.showOverlay({ render: () => ["overlay"], handleInput() {}, invalidate() {} });
      harness.terminal.send("\u001b[20~");
      assert.equal(harness.mainScrollView?.primary, true);
      overlay.hide();
      harness.terminal.send("\u001b[20~");
      sideTui.renderNow(true);
      assert.equal(side.focused, true);
      assert.equal(side.scrollView.primary, true);
      assert.equal(harness.mainScrollView?.primary, false);
      harness.terminal.send("\u001b[1;5H");
      assert.equal(side.scrollView.scrollTop, 0);
      assert.equal(harness.mainScrollView?.scrollTop, 0);
      close();
      assert.equal(await running, "closed");
      assert.equal(harness.mainScrollView?.primary, true);
    } finally {
      close?.();
      await running;
      harness.parent.stop();
      setKeybindings(previous);
    }
  },
);

test("the registered command forwards its session signal through the real fullscreen context proxy", async () => {
  const harness = createHarness();
  const mock = createMockPi();
  let received: AbortSignal | undefined;
  btw(mock.pi, {
    loadSettings: async () => ({}),
    resolveModel: async () =>
      ({ kind: "selected", selected: { model: { id: "test", provider: "test", reasoning: false } } }) as never,
    runFullscreen: (ctx, run, options) => runBtwFullscreen(ctx, run, options, { createTui: harness.createTui }),
    runThread: async ({ ctx }) => {
      received = ctx.signal;
      return { kind: "closed" };
    },
  });
  const command = mock.commands.get("btw");
  assert.ok(command);
  const ctx = Object.assign(Object.create(harness.ctx), {
    mode: "tui",
    hasUI: true,
    sessionManager: { getBranch: () => [] },
  }) as never;
  await command.handler("question", ctx);
  assert.ok(received);
  assert.equal(received.aborted, false);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
});

test.each([undefined, {}, { render: () => [] }])(
  "incompatible fullscreen parent layout %j fails before terminal handoff",
  async (parentLayout) => {
    const harness = createHarness({ parentMode: "fullscreen", parentLayout });
    await assert.rejects(
      runBtwFullscreen(harness.ctx, async () => "unused", { layout: "left-pane" }, { createTui: harness.createTui }),
      /cannot compose/u,
    );
    assert.deepEqual(harness.events, []);
  },
);

test("missing native viewport fails before terminal handoff", async () => {
  const harness = createHarness({ parentMode: "fullscreen", parentLayout: { render: () => [], invalidate() {} } });
  await assert.rejects(
    runBtwFullscreen(harness.ctx, async () => "unused", { layout: "right-pane" }, { createTui: harness.createTui }),
    /cannot identify/u,
  );
  assert.deepEqual(harness.events, []);
});

test("a stale signal getter settles a queued host without terminal handoff", async () => {
  const harness = createHarness({ signalError: new Error("stale context") });
  await assert.rejects(
    runBtwFullscreen(harness.ctx, async () => "unused", {}, { createTui: harness.createTui }),
    /stale context/u,
  );
  assert.deepEqual(harness.events, []);
});

test("split viewport cleanup failure still clears layout and disposes the component", async () => {
  const harness = createHarness({ viewportResetError: new Error("viewport cleanup failed") });
  let close!: () => void;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom((_tui, _theme, _keys, done) => {
        close = () => done("closed");
        return {
          render: () => ["side"],
          invalidate() {},
          dispose() {
            harness.events.push("component.dispose");
          },
        };
      }),
    { layout: "left-pane" },
    { createTui: harness.createTui },
  );
  const rejected = assert.rejects(running, /viewport cleanup failed/u);
  await flushAsyncWork();
  close();
  await rejected;
  assert.equal(harness.events.includes("fullscreen.layout.clear"), true);
  assert.equal(harness.events.filter((event) => event === "component.dispose").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
});

test("cancellation releases signal-ignoring work and rejects late captured UI writes", async () => {
  const harness = createHarness();
  const owner = new AbortController();
  let write!: (text: string) => void;
  let release!: () => void;
  const running = runBtwFullscreen(
    harness.ctx,
    async (ctx) => {
      write = ctx.ui.setEditorText;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return "late";
    },
    { signal: owner.signal },
    { createTui: harness.createTui },
  );
  const rejected = assert.rejects(running, /disposed/u);
  await flushAsyncWork();
  owner.abort();
  await rejected;
  assert.throws(() => write("stale draft"), /disposed/u);
  assert.equal(harness.editorText, "main draft");
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
  release();
  await flushAsyncWork();
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
});

test("quit ownership stops the side renderer without restarting the parent", async () => {
  const harness = createHarness();
  const owner = new AbortController();
  let restoreAllowed = true;
  const running = runBtwFullscreen(
    harness.ctx,
    async () => new Promise<never>(() => {}),
    { signal: owner.signal, canRestoreParent: () => restoreAllowed },
    { createTui: harness.createTui },
  );
  const rejected = assert.rejects(running, /disposed/u);
  await flushAsyncWork();
  restoreAllowed = false;
  owner.abort();
  await rejected;
  assert.equal(harness.events.filter((event) => event === "fullscreen.stop:true").length, 1);
  assert.equal(harness.events.includes("parent.start"), false);
  assert.equal(
    harness.events.some((event) => event.startsWith("parent.renderNow")),
    false,
  );
});

test("dedicated fullscreen owns the terminal while side custom UI runs and restores it afterward", async () => {
  const harness = createHarness();
  const result = await runBtwFullscreen(
    harness.ctx,
    async (ctx) => {
      ctx.ui.notify("side notice", "info");
      assert.equal(ctx.ui.getEditorText(), "main draft");
      ctx.ui.setEditorText("brought side context");
      return ctx.ui.custom<string>((tui, _theme, _keys, done) => {
        assert.equal(tui.mode, "fullscreen");
        return immediateComponent(done, harness.events);
      });
    },
    {},
    { createTui: harness.createTui },
  );

  assert.equal(result, "side result");
  assert.equal(harness.editorText, "brought side context");
  assert.deepEqual(harness.notifications, ["side notice"]);
  assert.deepEqual(harness.events, [
    "parent.stop:true",
    "fullscreen.start",
    "fullscreen.flash:side notice",
    "component.dispose",
    "fullscreen.stop:true",
    "parent.start",
    "parent.renderNow:false",
  ]);
});

test("dedicated fullscreen mounts only opt-in components as explicit viewport layouts", async () => {
  const harness = createHarness();
  let closeSide: (() => void) | undefined;
  const layoutRoot: Component = {
    render: () => ["layout root"],
    invalidate() {},
  };
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((_tui, _theme, _keys, done) => {
        closeSide = () => done("closed");
        return {
          render: () => ["side"],
          invalidate() {},
          dispose() {},
          getFullscreenLayout: () => layoutRoot,
        };
      }),
    {},
    { createTui: harness.createTui },
  );
  await flushAsyncWork();
  assert.ok(closeSide);
  assert.equal(harness.events.includes("fullscreen.layout"), true);
  assert.equal(harness.events.includes("fullscreen.add"), false);
  closeSide();

  assert.equal(await running, "closed");
  assert.equal(harness.events.includes("fullscreen.layout.clear"), true);
});

test("a layout mount failure clears the root, disposes the component, and restores the parent", async () => {
  const harness = createHarness({ layoutMountError: new Error("layout mount failed") });
  await assert.rejects(
    runBtwFullscreen(
      harness.ctx,
      (ctx) =>
        ctx.ui.custom((_tui, _theme, _keys, _done) => ({
          render: () => ["side"],
          invalidate() {},
          dispose() {
            harness.events.push("component.dispose");
          },
          getFullscreenLayout: () => ({
            render: () => ["layout root"],
            invalidate() {},
          }),
        })),
      {},
      { createTui: harness.createTui },
    ),
    /layout mount failed/,
  );

  assert.equal(harness.events.includes("fullscreen.layout.clear"), true);
  assert.equal(harness.events.filter((event) => event === "component.dispose").length, 1);
  assert.equal(harness.events.filter((event) => event === "fullscreen.stop:true").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
});

test("dedicated fullscreen keeps ordinary custom components on the implicit document path", async () => {
  const harness = createHarness();
  let closeSide: (() => void) | undefined;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((_tui, _theme, _keys, done) => {
        closeSide = () => done("closed");
        return {
          render: () => ["side"],
          invalidate() {},
          dispose() {},
        };
      }),
    {},
    { createTui: harness.createTui },
  );
  await flushAsyncWork();
  assert.ok(closeSide);
  assert.equal(harness.events.includes("fullscreen.add"), true);
  assert.equal(harness.events.includes("fullscreen.layout"), false);
  closeSide();

  assert.equal(await running, "closed");
  assert.equal(harness.events.includes("fullscreen.remove"), true);
});

test("dedicated fullscreen restores the parent before propagating a side-flow error", async () => {
  const harness = createHarness();
  await assert.rejects(
    runBtwFullscreen(
      harness.ctx,
      async () => {
        throw new Error("side failed");
      },
      {},
      { createTui: harness.createTui },
    ),
    /side failed/,
  );

  assert.deepEqual(harness.events, [
    "parent.stop:true",
    "fullscreen.start",
    "fullscreen.stop:true",
    "parent.start",
    "parent.renderNow:false",
  ]);
});

test("side-flow and physical cleanup failures retain both causes", async () => {
  const flowError = new Error("side flow failed");
  const cleanupError = new Error("fullscreen stop failed");
  const harness = createHarness({ fullscreenStopError: cleanupError });
  await assert.rejects(
    runBtwFullscreen(
      harness.ctx,
      async () => {
        throw flowError;
      },
      {},
      { createTui: harness.createTui },
    ),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors, [flowError, cleanupError]);
      return true;
    },
  );
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
});

test("failed child creation and restoration retain both causes without retrying terminal ownership", async () => {
  const entryError = new Error("child creation failed");
  const restoreError = new Error("parent start failed");
  const harness = createHarness({ parentStartError: restoreError });
  await assert.rejects(
    runBtwFullscreen(
      harness.ctx,
      async () => "unused",
      {},
      {
        createTui: () => {
          throw entryError;
        },
      },
    ),
    (error: unknown) => {
      assert.ok(error instanceof AggregateError);
      assert.deepEqual(error.errors, [entryError, restoreError]);
      return true;
    },
  );
  assert.deepEqual(harness.events, ["parent.stop:true", "parent.start", "parent.renderNow:false"]);
});

test("a fullscreen stop failure still restarts the parent before it propagates", async () => {
  const harness = createHarness({ fullscreenStopError: new Error("fullscreen stop failed") });
  await assert.rejects(
    runBtwFullscreen(harness.ctx, async () => "done", {}, { createTui: harness.createTui }),
    /fullscreen stop failed/,
  );

  assert.deepEqual(harness.events, [
    "parent.stop:true",
    "fullscreen.start",
    "fullscreen.stop:true",
    "parent.start",
    "parent.renderNow:false",
  ]);
});

test("disposing the fullscreen host closes active side UI and restores terminal ownership once", async () => {
  const harness = createHarness();
  let closeSide: (() => void) | undefined;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom<"closed">((_tui, _theme, _keys, done) => {
        closeSide = () => done("closed");
        return {
          render: () => ["waiting"],
          invalidate() {},
          dispose() {
            harness.events.push("component.dispose");
            closeSide?.();
          },
        };
      }),
    {},
    { createTui: harness.createTui },
  );
  await waitForCondition(() => closeSide !== undefined, "side UI did not mount before disposal");
  assert.ok(harness.outerComponent);
  harness.outerComponent.dispose();
  harness.outerComponent.dispose();

  assert.equal(await running, "closed");
  assert.equal(harness.events.filter((event) => event === "fullscreen.stop:true").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
  assert.equal(harness.events.filter((event) => event === "component.dispose").length, 1);
});

test("disposal restores the parent and disposes a custom component whose factory settles late", async () => {
  const harness = createHarness();
  let releaseFactory: ((component: FakeComponent) => void) | undefined;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom(
        (_tui, _theme, _keys, _done) =>
          new Promise<FakeComponent>((resolve) => {
            releaseFactory = resolve;
          }),
      ),
    {},
    { createTui: harness.createTui },
  );
  await waitForCondition(() => releaseFactory !== undefined, "side factory did not start before disposal");
  assert.ok(harness.outerComponent);
  harness.outerComponent.dispose();
  await assert.rejects(running, /dedicated pi-btw UI was disposed/i);
  assert.ok(releaseFactory);
  releaseFactory({
    render: () => ["late"],
    invalidate() {},
    dispose() {
      harness.events.push("late-component.dispose");
    },
  });
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(harness.events.filter((event) => event === "fullscreen.stop:true").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
  assert.equal(harness.events.filter((event) => event === "late-component.dispose").length, 1);
});

test("done wins over a later asynchronous custom factory rejection", async () => {
  const harness = createHarness();
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom((_tui, _theme, _keys, done) => {
        done("completed result");
        return Promise.reject(new Error("factory failed after done"));
      }),
    {},
    { createTui: harness.createTui },
  );

  await flushAsyncWork();

  assert.equal(await running, "completed result");
  assert.equal(harness.events.filter((event) => event === "fullscreen.stop:true").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
});

test("done restores the parent without waiting for an asynchronous custom factory", async () => {
  const harness = createHarness();
  let releaseFactory: ((component: FakeComponent) => void) | undefined;
  const running = runBtwFullscreen(
    harness.ctx,
    (ctx) =>
      ctx.ui.custom((_tui, _theme, _keys, done) => {
        done("completed result");
        return new Promise<FakeComponent>((resolve) => {
          releaseFactory = resolve;
        });
      }),
    {},
    { createTui: harness.createTui },
  );
  let observed: unknown = "pending";
  void running.then(
    (value) => {
      observed = value;
    },
    (error: unknown) => {
      observed = error;
    },
  );

  await flushAsyncWork();
  assert.ok(releaseFactory);
  const restoredBeforeFactorySettled = harness.events.includes("parent.start");
  releaseFactory({
    render: () => ["late"],
    invalidate() {},
    dispose() {
      harness.events.push("late-after-done.dispose");
    },
  });
  await flushAsyncWork();

  assert.equal(restoredBeforeFactorySettled, true);
  assert.equal(observed, "completed result");
  assert.equal(await running, "completed result");
  assert.equal(harness.events.filter((event) => event === "fullscreen.stop:true").length, 1);
  assert.equal(harness.events.filter((event) => event === "parent.start").length, 1);
  assert.equal(harness.events.filter((event) => event === "late-after-done.dispose").length, 1);
});
