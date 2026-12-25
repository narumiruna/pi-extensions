// Cohesion justification: this command regression matrix shares settings and selector fixtures while
// cross-checking standard navigation against specialized preview, layout, and editor workflows.
import "../../../test/mock-run-editor.js";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { initTheme, type KeybindingsManager } from "@earendil-works/pi-coding-agent";
import { type Component, getKeybindings, visibleWidth } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { describe, test } from "vitest";
import { createCustomSelectorHarness, createMockContext, createMockPi } from "../../../test/support.js";
import { registerStatuslineCommand } from "../src/commands.js";
import {
  DEFAULT_STATUSLINE_DOCUMENT,
  loadStatuslineSettings,
  loadStatuslineSettingsForAgent,
  saveStatuslineSettingsDocument,
  settingsFilePath,
} from "../src/settings.js";

initTheme("dark", false);

interface PickerComponent {
  render?(width: number): string[];
  handleInput?(data: string): void;
}

function screenTitle(title: string) {
  return (
    title
      .split("\n")
      .map((line) => stripVTControlCharacters(line).trim())
      .find((line) => line && !/^─+$/u.test(line)) ?? title
  );
}

function selectCustomLayout(title: string, choices: string[]): string | undefined {
  if (screenTitle(title) === "pi-statusline") return "Advanced";
  if (screenTitle(title) === "pi-statusline — Advanced") {
    return choices.find((choice) => choice.startsWith("Custom layout ("));
  }
  return undefined;
}

function selectInformationProfile(title: string, choices: string[]): string | undefined {
  if (screenTitle(title) === "pi-statusline") return choices[1];
  if (title.includes("Information level")) return choices[0];
  return undefined;
}

function remappedStatuslineKeybindings(): Pick<KeybindingsManager, "matches" | "getKeys"> {
  return {
    matches(data, binding) {
      if (binding === "tui.select.cancel") return data === "q";
      if (binding === "tui.select.confirm" || binding === "tui.input.submit") {
        return data === "\r";
      }
      if (binding === "tui.select.up") return data === "\u001b[A";
      if (binding === "tui.select.down") return data === "\u001b[B";
      if (binding === "tui.select.pageUp") return data === "\u0002";
      if (binding === "tui.select.pageDown") return data === "\u0016";
      return false;
    },
    getKeys(binding) {
      if (binding === "tui.select.cancel") return ["q"];
      if (binding === "tui.select.confirm" || binding === "tui.input.submit") return ["enter"];
      if (binding === "tui.select.up") return ["up"];
      if (binding === "tui.select.down") return ["down"];
      if (binding === "tui.select.pageUp") return ["ctrl+b"];
      if (binding === "tui.select.pageDown") return ["ctrl+v"];
      return [];
    },
  };
}

function customPalettePicker(
  inputs: string[],
  inspect?: (lines: string[]) => void,
  inspectNarrow?: (lines: string[]) => void,
) {
  return async (factory: (...args: unknown[]) => unknown) => {
    let result: unknown;
    const component = (await factory(
      { terminal: { rows: 24 }, requestRender() {} },
      {
        fg: (_color: string, text: string) => text,
        bold: (text: string) => text,
      },
      getKeybindings(),
      (value: unknown) => {
        result = value;
      },
    )) as PickerComponent;
    if (inspect && component.render) inspect(component.render(100));
    if (inspectNarrow && component.render) inspectNarrow(component.render(20));
    for (const input of inputs) component.handleInput?.(input);
    return result;
  };
}

test("/statusline keeps compatibility subcommands and an argument-free interactive menu", async () => {
  const mock = createMockPi();
  registerStatuslineCommand(mock.pi, {
    settingsPath: "/tmp/missing-pi-statusline-menu.json",
    getLoaded: () => loadStatuslineSettings("/tmp/missing-pi-statusline-menu.json"),
    apply() {},
  });
  const command = mock.commands.get("statusline");
  assert.ok(command?.getArgumentCompletions);
  assert.deepEqual(
    (command.getArgumentCompletions("") as Array<{ value: string }>).map((item) => item.value),
    ["settings", "status", "help"],
  );
  assert.deepEqual(
    (command.getArgumentCompletions("st") as Array<{ value: string }>).map((item) => item.value),
    ["status"],
  );
  let selectCalls = 0;
  let mainChoices: string[] = [];
  const context = createMockContext({
    mode: "tui",
    select: async (_title: string, choices: string[]) => {
      selectCalls += 1;
      mainChoices = choices;
      return undefined;
    },
  });

  await command.handler("", context.ctx);
  assert.equal(selectCalls, 1);
  assert.deepEqual(mainChoices, ["Appearance (tokyo-night)", "Information (balanced)", "Advanced", "Status"]);

  await command.handler("palette", context.ctx);
  assert.equal(selectCalls, 1);
  assert.match(context.notifications.at(-1)?.message ?? "", /unknown.*palette/iu);
});

test("information profiles use the standard choice screen with current state and details", async () => {
  const mock = createMockPi();
  registerStatuslineCommand(mock.pi, {
    settingsPath: "/tmp/missing-pi-statusline-choice.json",
    getLoaded: () => loadStatuslineSettings("/tmp/missing-pi-statusline-choice.json"),
    apply() {},
  });
  let customCalls = 0;
  let informationWasStandard = false;
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    custom: async (factory: unknown) => {
      customCalls += 1;
      const harness = createCustomSelectorHarness(factory, 80);
      if (customCalls === 1) {
        assert.equal(harness.isPiTuiKitScreen, true);
        harness.handleInput("tui.select.down");
        harness.handleInput("tui.select.confirm");
      } else {
        informationWasStandard = harness.isPiTuiKitScreen;
        if (informationWasStandard) {
          const rendered = harness.render().join("\n");
          assert.match(rendered, /Balanced.*✓ current/);
          assert.match(rendered, /Segments:/);
        }
        harness.handleInput("tui.select.cancel");
      }
      return harness.result;
    },
  });

  await mock.commands.get("statusline")?.handler("", context.ctx);
  assert.equal(customCalls, 2);
  assert.equal(informationWasStandard, true);
});

describe("fresh explicit statusline controls seed their first save without passive creation", () => {
  const scenarios = [
    {
      name: "appearance",
      select: (title: string, choices: string[]) =>
        screenTitle(title) === "pi-statusline" || title.includes("Palette preset") ? choices[0] : undefined,
      inputs: ["\r"],
    },
    {
      name: "information",
      select: selectInformationProfile,
      inputs: ["\r"],
    },
    {
      name: "custom layout",
      select: selectCustomLayout,
      inputs: ["\r", "\u001b"],
    },
  ] as const;

  for (const scenario of scenarios) {
    test(scenario.name, async () => {
      const root = mkdtempSync(join(tmpdir(), "pi-statusline-first-control-"));
      const path = settingsFilePath(root);
      try {
        let loaded = loadStatuslineSettings(path);
        assert.equal(existsSync(path), false);
        const mock = createMockPi();
        registerStatuslineCommand(mock.pi, {
          settingsPath: path,
          getLoaded: () => loaded,
          apply(next) {
            loaded = next;
          },
        });
        const context = createMockContext({
          mode: "tui",
          select: scenario.select,
          custom: customPalettePicker([...scenario.inputs]),
        });

        await mock.commands.get("statusline")?.handler("", context.ctx);

        assert.equal(existsSync(path), true);
        assert.equal(loaded.source, "user");
        assert.equal(typeof JSON.parse(readFileSync(path, "utf8")), "object");
        assert.doesNotMatch(context.notifications.at(-1)?.message ?? "", /Fix pi-statusline/u);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

describe("failed first-run statusline application restores the missing file", () => {
  for (const scenario of [
    { name: "appearance", menuIndex: 0 },
    { name: "information", menuIndex: 1 },
  ] as const) {
    test(scenario.name, async () => {
      const root = mkdtempSync(join(tmpdir(), "pi-statusline-first-rollback-"));
      const path = settingsFilePath(root);
      try {
        let loaded = loadStatuslineSettings(path);
        const mock = createMockPi();
        registerStatuslineCommand(mock.pi, {
          settingsPath: path,
          getLoaded: () => loaded,
          apply(next) {
            if (next.source === "user") throw new Error("footer rejected settings");
            loaded = next;
          },
        });
        const context = createMockContext({
          mode: "tui",
          select: (title: string, choices: string[]) => {
            if (screenTitle(title) === "pi-statusline") return choices[scenario.menuIndex];
            if (scenario.name === "appearance" && title.includes("Palette preset")) {
              return choices[0];
            }
            if (scenario.name === "information" && title.includes("Information level")) {
              return choices[0];
            }
            return undefined;
          },
          custom: customPalettePicker(["\r"]),
        });

        await mock.commands.get("statusline")?.handler("", context.ctx);

        assert.equal(existsSync(path), false);
        assert.equal(loaded.source, "built-in");
        assert.match(context.notifications.at(-1)?.message ?? "", /could not be applied|not saved/iu);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

test("failed statusline application preserves a canonical file replaced before rollback", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-concurrent-rollback-"));
  const path = settingsFilePath(root);
  const original = `${JSON.stringify({ palettePreset: "sunset", future: "original" })}\n`;
  const concurrent = `${JSON.stringify({ palettePreset: "ocean", future: "newer" })}\n`;
  writeFileSync(path, original);
  try {
    const loaded = loadStatuslineSettings(path);
    const mock = createMockPi();
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply(next) {
        if (next.rawDocument !== original) {
          writeFileSync(path, concurrent);
          throw new Error("footer rejected settings");
        }
      },
    });
    const context = createMockContext({
      mode: "tui",
      select: (title: string, choices: string[]) =>
        screenTitle(title) === "pi-statusline" || title.includes("Palette preset") ? choices[0] : undefined,
      custom: customPalettePicker(["\r"]),
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);

    assert.equal(readFileSync(path, "utf8"), concurrent);
    assert.match(context.notifications.at(-1)?.message ?? "", /rollback failed.*newer file was preserved/iu);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("failed updates from legacy statusline settings remove the new canonical file", () => {
  const scenarios = [
    {
      name: "appearance",
      select: (title: string, choices: string[]) =>
        screenTitle(title) === "pi-statusline" || title.includes("Palette preset") ? choices[0] : undefined,
      inputs: ["\r"],
    },
    {
      name: "information",
      select: selectInformationProfile,
      inputs: ["\r"],
    },
    {
      name: "custom layout",
      select: selectCustomLayout,
      inputs: ["\r", "\u001b"],
    },
    {
      name: "JSON editor",
      select: (title: string) =>
        screenTitle(title) === "pi-statusline"
          ? "Advanced"
          : screenTitle(title) === "pi-statusline — Advanced"
            ? "Edit settings JSON"
            : undefined,
      inputs: [],
      editor: async () => JSON.stringify({ palettePreset: "ocean" }),
    },
  ] as const;

  for (const scenario of scenarios) {
    test(scenario.name, async () => {
      const root = mkdtempSync(join(tmpdir(), "pi-statusline-legacy-rollback-"));
      const canonicalPath = settingsFilePath(root);
      const legacyPath = join(root, "pi-statusline-settings.json");
      const legacyDocument = `${JSON.stringify({
        palettePreset: "sunset",
        segments: ["model", "cwd"],
        future: { retained: true },
      })}\n`;
      writeFileSync(legacyPath, legacyDocument);
      try {
        let loaded = loadStatuslineSettingsForAgent(root);
        let applyCalls = 0;
        const mock = createMockPi();
        registerStatuslineCommand(mock.pi, {
          settingsPath: canonicalPath,
          getLoaded: () => loaded,
          apply(next) {
            loaded = next;
            applyCalls += 1;
            if (applyCalls === 1) throw new Error("footer rejected settings");
          },
        });
        const context = createMockContext({
          mode: "tui",
          select: scenario.select,
          custom: customPalettePicker([...scenario.inputs]),
          ...("editor" in scenario ? { editor: scenario.editor } : {}),
        });

        await mock.commands.get("statusline")?.handler("", context.ctx);

        assert.equal(existsSync(canonicalPath), false);
        assert.equal(readFileSync(legacyPath, "utf8"), legacyDocument);
        assert.equal(loaded.settingsPath, legacyPath);
        assert.equal(loaded.rawDocument, legacyDocument);
        assert.equal(applyCalls, 2);
        assert.match(context.notifications.at(-1)?.message ?? "", /footer rejected settings/iu);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
});

test("segment menu toggles displayed segments and preserves JSON fields and layout order", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  writeFileSync(
    path,
    JSON.stringify({
      segments: ["model", "line_break", "cwd"],
      future: { retained: true },
    }),
  );
  try {
    const mock = createMockPi();
    let loaded = loadStatuslineSettings(path);
    const appliedSegments: string[][] = [];
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply(next) {
        loaded = next;
        appliedSegments.push([...next.config.segments]);
      },
    });
    const selections: Array<{ title: string; choices: string[] }> = [];
    let initialScreen = "";
    let changedScreen = "";
    const context = createMockContext({
      mode: "tui",
      select: async (title: string, choices: string[]) => {
        selections.push({ title, choices });
        return selectCustomLayout(title, choices);
      },
      custom: async (factory: (...args: unknown[]) => unknown) => {
        let result: unknown;
        const component = factory(
          { requestRender() {} },
          {
            fg: (_color: string, text: string) => text,
            bold: (text: string) => text,
          },
          getKeybindings(),
          (value: unknown) => {
            result = value;
          },
        ) as PickerComponent;
        initialScreen = component.render?.(100).join("\n") ?? "";
        component.handleInput?.("\r");
        changedScreen = component.render?.(100).join("\n") ?? "";
        component.handleInput?.("\u001b[A");
        component.handleInput?.("\u001b[A");
        component.handleInput?.("\r");
        component.handleInput?.("\u001b[A");
        component.handleInput?.("\r");
        component.handleInput?.("\u001b");
        return result;
      },
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);

    assert.deepEqual(selections[0]?.choices, [
      "Appearance (tokyo-night)",
      "Information (custom)",
      "Advanced",
      "Status",
    ]);
    assert.deepEqual(selections[1]?.choices, ["Custom layout (2/13 shown)", "Edit settings JSON", "Back"]);
    assert.match(initialScreen, /Statusline segments/u);
    assert.match(initialScreen.split("\n").find((line) => line.includes("brand")) ?? "", /hidden/u);
    assert.match(initialScreen.split("\n").find((line) => line.includes("model")) ?? "", /visible/u);
    assert.doesNotMatch(initialScreen, /line_break/u);
    assert.match(changedScreen.split("\n").find((line) => line.includes("model")) ?? "", /hidden/u);
    assert.deepEqual(appliedSegments, [["cwd"], ["cwd", "brand"], ["brand"]]);
    assert.deepEqual(loaded.config.segments, ["brand"]);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
      segments: ["brand"],
      future: { retained: true },
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("segment menu reorders visible segments immediately while preserving multiline layout", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  writeFileSync(path, `${JSON.stringify({ segments: ["model", "line_break", "cwd", "branch"], future: true })}\n`);
  try {
    const mock = createMockPi();
    let loaded = loadStatuslineSettings(path);
    const appliedSegments: string[][] = [];
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply(next) {
        loaded = next;
        appliedSegments.push([...next.config.segments]);
      },
    });
    let initialScreen = "";
    let narrowScreen = "";
    let finalScreen = "";
    const context = createMockContext({
      mode: "tui",
      select: selectCustomLayout,
      custom: async (factory: (...args: unknown[]) => unknown) => {
        let result: unknown;
        const component = factory(
          { requestRender() {} },
          {
            fg: (_color: string, text: string) => text,
            bold: (text: string) => text,
          },
          getKeybindings(),
          (value: unknown) => {
            result = value;
          },
        ) as PickerComponent;
        const initialLines = component.render?.(100) ?? [];
        initialScreen = initialLines.join("\n");
        assert.ok(initialLines.length <= 17);
        const narrowLines = component.render?.(20) ?? [];
        narrowScreen = narrowLines.join("\n");
        assert.ok(narrowLines.length <= 17);
        for (const line of narrowLines) assert.ok(visibleWidth(line) <= 20);
        component.handleInput?.("\u001b[1;3B");
        component.handleInput?.("\u001b[1;3A");
        component.handleInput?.("\u001b[1;3B");
        finalScreen = component.render?.(100).join("\n") ?? "";
        component.handleInput?.("\u001b");
        return result;
      },
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);

    assert.ok(initialScreen.indexOf("model") < initialScreen.indexOf("cwd"));
    assert.ok(finalScreen.indexOf("cwd") < finalScreen.indexOf("model"));
    assert.match(initialScreen, /Visible.*render order/u);
    assert.match(initialScreen, /Hidden.*not rendered/u);
    assert.match(initialScreen.split("\n").find((line) => line.includes("model")) ?? "", /row 1/u);
    assert.match(initialScreen.split("\n").find((line) => line.includes("cwd")) ?? "", /row 2/u);
    assert.match(finalScreen.split("\n").find((line) => line.includes("cwd")) ?? "", /row 1/u);
    assert.match(finalScreen.split("\n").find((line) => line.includes("model")) ?? "", /row 2/u);
    assert.match(narrowScreen, /Enter\/Space toggle/u);
    assert.match(narrowScreen, /M move/u);
    assert.match(narrowScreen, /Alt\+↑\/↓ quick move/u);
    assert.match(narrowScreen, /Esc\/Ctrl\+C close/u);
    assert.deepEqual(appliedSegments, [
      ["cwd", "line_break", "model", "branch"],
      ["model", "line_break", "cwd", "branch"],
      ["cwd", "line_break", "model", "branch"],
    ]);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
      segments: ["cwd", "line_break", "model", "branch"],
      future: true,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("segment menu adds and removes line breaks after the selected visible segment", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  writeFileSync(path, `${JSON.stringify({ segments: ["model", "cwd", "branch"], future: true })}\n`);
  try {
    const mock = createMockPi();
    let loaded = loadStatuslineSettings(path);
    const appliedSegments: string[][] = [];
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply(next) {
        loaded = next;
        appliedSegments.push([...next.config.segments]);
      },
    });
    let screenWithBreak = "";
    let screenWithTwoBreaks = "";
    let screenAfterRemoval = "";
    const context = createMockContext({
      mode: "tui",
      select: selectCustomLayout,
      custom: async (factory: (...args: unknown[]) => unknown) => {
        let result: unknown;
        const component = factory(
          { requestRender() {} },
          {
            fg: (_color: string, text: string) => text,
            bold: (text: string) => text,
          },
          getKeybindings(),
          (value: unknown) => {
            result = value;
          },
        ) as PickerComponent;
        component.handleInput?.("b");
        screenWithBreak = component.render?.(100).join("\n") ?? "";
        component.handleInput?.("\u001b[B");
        component.handleInput?.("B");
        screenWithTwoBreaks = component.render?.(100).join("\n") ?? "";
        component.handleInput?.("B");
        screenAfterRemoval = component.render?.(100).join("\n") ?? "";
        component.handleInput?.("\u001b");
        return result;
      },
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);

    assert.match(screenWithBreak.split("\n").find((line) => line.includes("model")) ?? "", /break after/iu);
    assert.match(screenWithBreak.split("\n").find((line) => line.includes("cwd")) ?? "", /row 2/u);
    assert.match(screenWithBreak, /B add\/remove line break after/iu);
    assert.match(screenWithTwoBreaks.split("\n").find((line) => line.includes("cwd")) ?? "", /break after/iu);
    assert.match(screenWithTwoBreaks.split("\n").find((line) => line.includes("branch")) ?? "", /row 3/u);
    assert.doesNotMatch(screenAfterRemoval.split("\n").find((line) => line.includes("cwd")) ?? "", /break after/iu);
    assert.deepEqual(appliedSegments, [
      ["model", "line_break", "cwd", "branch"],
      ["model", "line_break", "cwd", "line_break", "branch"],
      ["model", "line_break", "cwd", "branch"],
    ]);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
      segments: ["model", "line_break", "cwd", "branch"],
      future: true,
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("segment menu offers Move mode and explains unavailable moves", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  writeFileSync(path, `${JSON.stringify({ segments: ["model", "cwd"] })}\n`);
  try {
    const mock = createMockPi();
    let loaded = loadStatuslineSettings(path);
    const appliedSegments: string[][] = [];
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply(next) {
        loaded = next;
        appliedSegments.push([...next.config.segments]);
      },
    });
    let boundaryScreen = "";
    let moveModeScreen = "";
    let hiddenScreen = "";
    const context = createMockContext({
      mode: "tui",
      select: selectCustomLayout,
      custom: async (factory: (...args: unknown[]) => unknown) => {
        let result: unknown;
        const component = factory(
          { requestRender() {} },
          {
            fg: (_color: string, text: string) => text,
            bold: (text: string) => text,
          },
          getKeybindings(),
          (value: unknown) => {
            result = value;
          },
        ) as PickerComponent;
        component.handleInput?.("\u001b[1;3A");
        boundaryScreen = component.render?.(100).join("\n") ?? "";
        component.handleInput?.("m");
        moveModeScreen = component.render?.(100).join("\n") ?? "";
        component.handleInput?.("\u001b[B");
        component.handleInput?.("\r");
        component.handleInput?.("\r");
        component.handleInput?.("m");
        hiddenScreen = component.render?.(100).join("\n") ?? "";
        component.handleInput?.("\u001b");
        return result;
      },
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);

    assert.match(boundaryScreen, /already the first visible segment/iu);
    assert.match(moveModeScreen, /Move mode.*model/iu);
    assert.match(hiddenScreen, /show.*before moving/iu);
    assert.deepEqual(appliedSegments, [["cwd", "model"], ["cwd"]]);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { segments: ["cwd"] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(["normal", "move"] as const)(
  "segment menu keeps Ctrl+C as hard close in %s mode when cancellation is remapped",
  async (mode) => {
    const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
    const path = settingsFilePath(root);
    writeFileSync(path, `${JSON.stringify({ segments: ["model", "cwd"], future: { retained: true } })}\n`);
    try {
      const mock = createMockPi();
      let loaded = loadStatuslineSettings(path);
      const appliedSegments: string[][] = [];
      registerStatuslineCommand(mock.pi, {
        settingsPath: path,
        getLoaded: () => loaded,
        apply(next) {
          loaded = next;
          appliedSegments.push([...next.config.segments]);
        },
      });
      const tui = createTuiHarness({
        width: 20,
        rows: 20,
        keybindings: remappedStatuslineKeybindings(),
      });
      let component: Component | undefined;
      const custom: typeof tui.custom = (factory, options) =>
        tui.custom(async (...args) => {
          component = await factory(...args);
          return component;
        }, options);
      const context = createMockContext({ mode: "tui", hasUI: true, custom });
      const running = mock.commands.get("statusline")?.handler("", context.ctx);

      await tui.waitForOpen();
      tui.press("tui.select.down");
      tui.press("tui.select.down");
      tui.press("tui.select.confirm");
      await tui.waitForPending();
      await tui.waitForOpen();
      tui.press("tui.select.confirm");
      await tui.waitForPending();
      await tui.waitForOpen();

      const initialFrame = tui.render();
      assert.equal(component?.capturesViewportInput, true);
      tui.send("\u0016");
      assert.notDeepEqual(tui.render(), initialFrame);
      tui.send("\u0002");
      assert.deepEqual(tui.render(), initialFrame);
      for (const line of initialFrame) assert.ok(visibleWidth(line) <= 20);
      assert.match(initialFrame.join("\n"), /q\/Ctrl\+C close/u);
      assert.equal(initialFrame.join("\n").match(/Ctrl\+C/gu)?.length, 1);
      if (mode === "normal") {
        tui.press("tui.select.confirm");
        assert.deepEqual(appliedSegments, [["cwd"]]);
      } else {
        tui.send("m");
        const moveFrame = tui.render();
        assert.equal(component?.capturesViewportInput, true);
        // Move mode owns viewport input, but does not page or reorder on paging keys.
        tui.send("\u0016");
        tui.send("\u0002");
        assert.deepEqual(tui.render(), moveFrame);
        assert.deepEqual(appliedSegments, []);
        for (const line of moveFrame) assert.ok(visibleWidth(line) <= 20);
        assert.match(moveFrame.join("\n"), /q leave move mode/u);
        assert.match(moveFrame.join("\n"), /Ctrl\+C close/u);
        tui.send("q");
        assert.doesNotMatch(tui.render().join("\n"), /Move mode/iu);
        tui.send("m");
        assert.match(tui.render().join("\n"), /Move mode/iu);
      }
      tui.press("ctrl+c");
      await running;

      assert.equal(tui.isOpen, false);
      assert.deepEqual(appliedSegments, mode === "normal" ? [["cwd"]] : []);
      assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
        segments: mode === "normal" ? ["cwd"] : ["model", "cwd"],
        future: { retained: true },
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("segment menu keeps displayed order when reordering cannot be saved", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  const original = `${JSON.stringify({ segments: ["model", "cwd"] })}\n`;
  writeFileSync(path, original);
  try {
    const mock = createMockPi();
    const loaded = loadStatuslineSettings(path);
    let applied = 0;
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply() {
        applied += 1;
      },
      save() {
        throw new Error("disk full");
      },
    });
    let screenAfterFailure = "";
    const context = createMockContext({
      mode: "tui",
      select: selectCustomLayout,
      custom: async (factory: (...args: unknown[]) => unknown) => {
        const component = factory(
          { requestRender() {} },
          {
            fg: (_color: string, text: string) => text,
            bold: (text: string) => text,
          },
          getKeybindings(),
          () => undefined,
        ) as PickerComponent;
        component.handleInput?.("\u001b[1;3B");
        screenAfterFailure = component.render?.(100).join("\n") ?? "";
        component.handleInput?.("\u001b");
      },
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);

    assert.ok(screenAfterFailure.indexOf("model") < screenAfterFailure.indexOf("cwd"));
    assert.equal(readFileSync(path, "utf8"), original);
    assert.equal(applied, 0);
    assert.match(context.notifications.at(-1)?.message ?? "", /not saved.*disk full/iu);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("segment menu rolls back its displayed value when saving fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  const original = `${JSON.stringify({ segments: ["model"] })}\n`;
  writeFileSync(path, original);
  try {
    const mock = createMockPi();
    const loaded = loadStatuslineSettings(path);
    let applied = 0;
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply() {
        applied += 1;
      },
      save() {
        throw new Error("disk full");
      },
    });
    let screenAfterFailure = "";
    const context = createMockContext({
      mode: "tui",
      select: selectCustomLayout,
      custom: async (factory: (...args: unknown[]) => unknown) => {
        const component = factory(
          { requestRender() {} },
          {
            fg: (_color: string, text: string) => text,
            bold: (text: string) => text,
          },
          getKeybindings(),
          () => undefined,
        ) as PickerComponent;
        component.handleInput?.("\r");
        screenAfterFailure = component.render?.(100).join("\n") ?? "";
        component.handleInput?.("\u001b");
      },
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);

    assert.match(screenAfterFailure.split("\n").find((line) => line.includes("brand")) ?? "", /hidden/u);
    assert.equal(readFileSync(path, "utf8"), original);
    assert.equal(applied, 0);
    assert.match(context.notifications.at(-1)?.message ?? "", /not saved.*disk full/iu);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("segment menu restores persisted and runtime settings when application fails", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  const original = `${JSON.stringify({ segments: ["model", "cwd"], future: true })}\n`;
  writeFileSync(path, original);
  try {
    const mock = createMockPi();
    let runtime = loadStatuslineSettings(path);
    let applyCalls = 0;
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => runtime,
      apply(next) {
        runtime = next;
        applyCalls += 1;
        if (applyCalls === 1) throw new Error("render failed");
      },
    });
    let screenAfterFailure = "";
    const context = createMockContext({
      mode: "tui",
      select: selectCustomLayout,
      custom: async (factory: (...args: unknown[]) => unknown) => {
        const component = factory(
          { requestRender() {} },
          {
            fg: (_color: string, text: string) => text,
            bold: (text: string) => text,
          },
          getKeybindings(),
          () => undefined,
        ) as PickerComponent;
        component.handleInput?.("\u001b[1;3B");
        screenAfterFailure = component.render?.(100).join("\n") ?? "";
        component.handleInput?.("\u001b");
      },
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);

    assert.ok(screenAfterFailure.indexOf("model") < screenAfterFailure.indexOf("cwd"));
    assert.equal(readFileSync(path, "utf8"), original);
    assert.deepEqual(runtime.config.segments, ["model", "cwd"]);
    assert.equal(applyCalls, 2);
    assert.match(context.notifications.at(-1)?.message ?? "", /not saved.*render failed/iu);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("palette picker uses the standard live choice interaction and restores preview on cancel", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  writeFileSync(path, JSON.stringify({ palettePreset: "sunset" }));
  try {
    const mock = createMockPi();
    const loaded = loadStatuslineSettings(path);
    const previews: Array<string | undefined> = [];
    let applied = 0;
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply() {
        applied += 1;
      },
      preview(palettePreset) {
        previews.push(palettePreset);
      },
    });
    const tui = createTuiHarness({ width: 20, rows: 20 });
    const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
    const running = mock.commands.get("statusline")?.handler("", context.ctx);

    await tui.waitForOpen();
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    await tui.waitForPending();
    const frame = tui.render();
    const plain = stripVTControlCharacters(frame.join("\n"));
    assert.match(plain, /Palette preset/iu);
    assert.match(plain, /sunset.*current/iu);
    assert.equal(frame.join("\n").includes("\u001b"), false);
    for (const line of frame) assert.ok(visibleWidth(line) <= 20);
    assert.deepEqual(previews, ["sunset"]);

    tui.press("tui.select.down");
    await tui.waitForPending();
    tui.press("tui.select.cancel");
    await running;

    assert.deepEqual(previews, ["sunset", "forest", undefined]);
    assert.equal(applied, 0);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { palettePreset: "sunset" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("palette picker stops on stale ownership without using the replaced context", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-stale-picker-"));
  const path = settingsFilePath(root);
  writeFileSync(path, JSON.stringify({ palettePreset: "sunset" }));
  try {
    const owner = new AbortController();
    const mock = createMockPi();
    const loaded = loadStatuslineSettings(path);
    const previews: Array<string | undefined> = [];
    let applied = 0;
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply() {
        applied += 1;
      },
      preview(palettePreset) {
        previews.push(palettePreset);
      },
      getMenuOwner: () => ({
        signal: owner.signal,
        isCurrent: () => !owner.signal.aborted,
      }),
    });
    const tui = createTuiHarness();
    const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
    const running = mock.commands.get("statusline")?.handler("", context.ctx);

    await tui.waitForOpen();
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    await tui.waitForPending();
    assert.deepEqual(previews, ["sunset"]);
    owner.abort(new DOMException("Session replaced", "AbortError"));
    await running;

    assert.deepEqual(previews, ["sunset"]);
    assert.equal(applied, 0);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { palettePreset: "sunset" });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("palette picker restores preview when Ctrl+C closes the interaction", async () => {
  const mock = createMockPi();
  const loaded = loadStatuslineSettings("/tmp/missing-pi-statusline-closed-picker.json");
  const previews: Array<string | undefined> = [];
  registerStatuslineCommand(mock.pi, {
    settingsPath: "/tmp/missing-pi-statusline-closed-picker.json",
    getLoaded: () => loaded,
    apply() {},
    preview(palettePreset) {
      previews.push(palettePreset);
    },
  });
  const tui = createTuiHarness();
  const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  const running = mock.commands.get("statusline")?.handler("", context.ctx);

  await tui.waitForOpen();
  tui.press("tui.select.confirm");
  await tui.waitForPending();
  await tui.waitForOpen();
  await tui.waitForPending();
  tui.press("ctrl+c");
  await running;

  assert.deepEqual(previews, ["tokyo-night", undefined]);
});

test("palette picker resets preview when its component is externally disposed", async () => {
  const mock = createMockPi();
  const loaded = loadStatuslineSettings("/tmp/missing-pi-statusline-disposed-picker.json");
  const previews: Array<string | undefined> = [];
  registerStatuslineCommand(mock.pi, {
    settingsPath: "/tmp/missing-pi-statusline-disposed-picker.json",
    getLoaded: () => loaded,
    apply() {},
    preview(palettePreset) {
      previews.push(palettePreset);
    },
  });
  const tui = createTuiHarness();
  const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  const running = mock.commands.get("statusline")?.handler("", context.ctx);

  await tui.waitForOpen();
  tui.press("tui.select.confirm");
  await tui.waitForPending();
  await tui.waitForOpen();
  await tui.waitForPending();
  tui.dispose();
  await running;

  assert.deepEqual(previews, ["tokyo-night", undefined]);
});

test("palette picker reports a final preview-reset failure without rejecting the command", async () => {
  const mock = createMockPi();
  const loaded = loadStatuslineSettings("/tmp/missing-pi-statusline-reset-picker.json");
  registerStatuslineCommand(mock.pi, {
    settingsPath: "/tmp/missing-pi-statusline-reset-picker.json",
    getLoaded: () => loaded,
    apply() {},
    preview(palettePreset) {
      if (palettePreset === undefined) throw new Error("reset failed");
    },
  });
  const tui = createTuiHarness();
  const context = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom });
  const running = mock.commands.get("statusline")?.handler("", context.ctx);

  await tui.waitForOpen();
  tui.press("tui.select.confirm");
  await tui.waitForPending();
  await tui.waitForOpen();
  await tui.waitForPending();
  tui.press("tui.select.cancel");
  await running;

  assert.match(context.notifications.at(-1)?.message ?? "", /preview.*reset.*reset failed/iu);
});

test("settings edits raw JSON transactionally and applies it immediately", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  writeFileSync(path, DEFAULT_STATUSLINE_DOCUMENT);
  try {
    const mock = createMockPi();
    let loaded = loadStatuslineSettings(path);
    let renders = 0;
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply(next) {
        loaded = next;
        renders += 1;
      },
    });
    let initial = "";
    const edited = `${JSON.stringify(
      { segments: ["model"], segmentText: { model: { prefix: "Model: " } }, future: true },
      null,
      "\t",
    )}\n`;
    const context = createMockContext({
      mode: "tui",
      editor: async (_title: string, value: string) => {
        initial = value;
        return edited;
      },
    });
    await mock.commands.get("statusline")?.handler("settings", context.ctx);
    assert.equal(initial, DEFAULT_STATUSLINE_DOCUMENT);
    assert.equal(readFileSync(path, "utf8"), edited);
    assert.deepEqual(loaded.config.segments, ["model"]);
    assert.equal(loaded.config.segmentText.model.prefix, "Model: ");
    assert.equal(renders, 1);
    assert.match(context.notifications.at(-1)?.message ?? "", /saved.*applied/i);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("palette picker preserves custom colors and unknown fields while applying a preset", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  writeFileSync(
    path,
    JSON.stringify({
      palette: { time: { fg: "#112233", bg: "#445566" } },
      future: { retained: true },
    }),
  );
  try {
    const mock = createMockPi();
    let loaded = loadStatuslineSettings(path);
    let applied = 0;
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply(next) {
        loaded = next;
        applied += 1;
      },
    });
    const selections: Array<{ title: string; choices: string[] }> = [];
    let pickerText = "";
    const context = createMockContext({
      mode: "tui",
      hasUI: true,
      select: async (title: string, choices: string[]) => {
        selections.push({ title, choices });
        if (title.includes("Palette preset")) {
          pickerText = `${title}\n${choices.join("\n")}`;
          return choices.find((choice) => choice.startsWith("ocean"));
        }
        return choices[0];
      },
      custom: customPalettePicker(["\u001b[B", "\u001b[B", "\r"], (lines) => {
        pickerText = lines.join("\n");
      }),
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);

    assert.deepEqual(selections[0]?.choices, ["Appearance (custom)", "Information (balanced)", "Advanced", "Status"]);
    assert.match(pickerText, /current: custom/u);
    for (const palettePreset of ["tokyo-night", "ocean", "sunset", "forest", "candy", "neon", "mono", "custom"]) {
      assert.match(pickerText, new RegExp(palettePreset, "u"));
    }
    assert.match(pickerText, /per-segment colors from settings JSON/u);
    assert.equal(loaded.config.palettePreset, "ocean");
    assert.deepEqual(loaded.config.palette.time, { fg: "#112233", bg: "#445566" });
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
      palette: { time: { fg: "#112233", bg: "#445566" } },
      future: { retained: true },
      palettePreset: "ocean",
    });
    assert.equal(applied, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("custom selection preserves an existing custom palette", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  const palette = { time: { fg: "#112233", bg: "#445566" } };
  writeFileSync(path, JSON.stringify({ palettePreset: "custom", palette, future: true }));
  try {
    const mock = createMockPi();
    let loaded = loadStatuslineSettings(path);
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply(next) {
        loaded = next;
      },
    });
    const context = createMockContext({
      mode: "tui",
      select: async (_title: string, choices: string[]) => choices[0],
      custom: customPalettePicker(["\r"]),
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);

    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
      palettePreset: "custom",
      palette,
      future: true,
    });
    assert.deepEqual(loaded.config.palette, palette);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("custom selection materializes the active legacy preset without losing unknown fields", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  writeFileSync(path, JSON.stringify({ palette: "forest", future: true }));
  try {
    const mock = createMockPi();
    let loaded = loadStatuslineSettings(path);
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply(next) {
        loaded = next;
      },
    });
    const context = createMockContext({
      mode: "tui",
      select: async (title: string, choices: string[]) =>
        title.includes("Palette preset") ? choices.find((choice) => choice.startsWith("custom")) : choices[0],
      custom: customPalettePicker(["\u001b[B", "\u001b[B", "\u001b[B", "\u001b[B", "\r"]),
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);

    const saved = JSON.parse(readFileSync(path, "utf8"));
    assert.equal(saved.palettePreset, "custom");
    assert.equal(saved.future, true);
    assert.equal(Object.keys(saved.palette).length, 13);
    assert.equal(saved.palette.model.bg, "#a7c080");
    assert.equal(saved.palette.cwd.bg, "#83c092");
    assert.equal(saved.palette.branch.bg, "#5f9f75");
    assert.equal(saved.palette.tools.bg, "#3f6f55");
    assert.equal(saved.palette.time.bg, "#293f35");
    assert.deepEqual(loaded.config.palette, saved.palette);
    assert.equal(loaded.config.palettePreset, "custom");
    assert.match(context.notifications.at(-1)?.message ?? "", /Edit settings JSON/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("palette picker cancellation and malformed settings leave the file unchanged", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  writeFileSync(path, "{broken");
  try {
    const mock = createMockPi();
    const loaded = loadStatuslineSettings(path);
    let applied = 0;
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply() {
        applied += 1;
      },
    });
    let selection: string | undefined;
    const context = createMockContext({
      mode: "tui",
      select: async (title: string, choices: string[]) => {
        if (!title.includes("Palette preset")) return choices[0];
        const target = selection;
        return target ? choices.find((choice) => choice.startsWith(target)) : undefined;
      },
      custom: (factory: (...args: unknown[]) => unknown) =>
        customPalettePicker(selection ? ["\u001b[B", "\r"] : ["\u001b"])(factory),
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);
    selection = "ocean";
    await mock.commands.get("statusline")?.handler("", context.ctx);

    assert.equal(readFileSync(path, "utf8"), "{broken");
    assert.equal(applied, 0);
    assert.match(context.notifications.at(-1)?.message ?? "", /Fix pi-statusline\.json/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("cancelled, invalid, and failed settings edits preserve file and runtime state", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  const original = `${JSON.stringify({ segments: ["model"] })}\n`;
  writeFileSync(path, original);
  try {
    const mock = createMockPi();
    let loaded = loadStatuslineSettings(path);
    let applied = 0;
    let nextEdit: string | undefined;
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply(next) {
        loaded = next;
        applied += 1;
      },
      save: (settingsPath, rawDocument) => {
        if (rawDocument.includes("publish")) throw new Error("publish failed");
        return saveStatuslineSettingsDocument(settingsPath, rawDocument);
      },
    });
    const context = createMockContext({
      mode: "tui",
      select: async (title: string) => (screenTitle(title) === "pi-statusline" ? "Advanced" : "Edit settings JSON"),
      editor: async () => nextEdit,
    });

    await mock.commands.get("statusline")?.handler("", context.ctx);
    nextEdit = JSON.stringify({ palette: "invalid" });
    await mock.commands.get("statusline")?.handler("", context.ctx);
    assert.match(context.notifications.at(-1)?.message ?? "", /not saved.*palette/i);
    nextEdit = JSON.stringify({ palette: { time: { fg: "red" } } });
    await mock.commands.get("statusline")?.handler("", context.ctx);
    assert.match(context.notifications.at(-1)?.message ?? "", /not saved.*palette\.time\.fg/i);
    nextEdit = JSON.stringify({ future: "publish" });
    await mock.commands.get("statusline")?.handler("", context.ctx);
    assert.match(context.notifications.at(-1)?.message ?? "", /publish failed/i);
    assert.equal(readFileSync(path, "utf8"), original);
    assert.deepEqual(loaded.config.segments, ["model"]);
    assert.equal(applied, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a submission returned after the settings owner retires has no side effects", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-retired-editor-"));
  t.onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const path = settingsFilePath(root);
  const owner = new AbortController();
  const mock = createMockPi();
  let applied = 0;
  registerStatuslineCommand(mock.pi, {
    settingsPath: path,
    getLoaded: () => loadStatuslineSettings(path),
    getMenuOwner: () => ({ signal: owner.signal, isCurrent: () => !owner.signal.aborted }),
    apply() {
      applied++;
    },
  });
  const context = createMockContext({
    mode: "tui",
    editor: async () => {
      owner.abort();
      return '{"segments":["time"]}';
    },
  });
  await mock.commands.get("statusline")?.handler("settings", context.ctx);
  assert.equal(existsSync(path), false);
  assert.equal(applied, 0);
  assert.deepEqual(context.notifications, []);
});

test("status distinguishes the loaded legacy path from the canonical save target", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-legacy-status-"));
  const canonicalPath = settingsFilePath(root);
  const legacyPath = join(root, "pi-statusline-settings.json");
  writeFileSync(legacyPath, DEFAULT_STATUSLINE_DOCUMENT);
  try {
    const loaded = loadStatuslineSettingsForAgent(root);
    assert.equal(existsSync(canonicalPath), false);
    const mock = createMockPi();
    registerStatuslineCommand(mock.pi, {
      settingsPath: canonicalPath,
      getLoaded: () => loaded,
      apply() {},
    });
    const context = createMockContext({ mode: "rpc", hasUI: true });

    await mock.commands.get("statusline")?.handler("status", context.ctx);

    const status = context.notifications.at(-1)?.message ?? "";
    assert.match(status, new RegExp(`active path: ${legacyPath}`, "u"));
    assert.match(status, new RegExp(`save target: ${canonicalPath}`, "u"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the menu shows status and direct help describes the current menu", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-statusline-command-"));
  const path = settingsFilePath(root);
  writeFileSync(path, JSON.stringify({ powerlineDecorations: false, extensionStatusStyle: "inherit" }));
  try {
    const mock = createMockPi();
    const loaded = loadStatuslineSettings(path);
    registerStatuslineCommand(mock.pi, {
      settingsPath: path,
      getLoaded: () => loaded,
      apply() {},
    });
    const context = createMockContext({ mode: "tui", select: async () => "Status" });

    await mock.commands.get("statusline")?.handler("", context.ctx);
    assert.match(context.notifications.at(-1)?.message ?? "", /source: user/u);
    assert.match(context.notifications.at(-1)?.message ?? "", /palette preset: tokyo-night/u);
    assert.match(context.notifications.at(-1)?.message ?? "", /powerline decorations: false/u);
    assert.match(context.notifications.at(-1)?.message ?? "", /extension status style: inherit/u);

    await mock.commands.get("statusline")?.handler("help", context.ctx);
    assert.match(context.notifications.at(-1)?.message ?? "", /powerlineDecorations/u);
    assert.match(context.notifications.at(-1)?.message ?? "", /extensionStatusStyle/u);
    assert.doesNotMatch(context.notifications.at(-1)?.message ?? "", /Status, (?:and )?Help/u);
    assert.match(context.notifications.at(-1)?.message ?? "", /segmentText/u);
    assert.match(context.notifications.at(-1)?.message ?? "", /truncationDirection/u);
    assert.match(context.notifications.at(-1)?.message ?? "", /palettePreset/u);
    assert.match(context.notifications.at(-1)?.message ?? "", /line_break/u);
    assert.match(context.notifications.at(-1)?.message ?? "", /M.*move mode/u);
    assert.match(context.notifications.at(-1)?.message ?? "", /Alt\+Up.*Alt\+Down/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("/statusline compatibility routes work in RPC and reject unknown or trailing input", async () => {
  const mock = createMockPi();
  registerStatuslineCommand(mock.pi, {
    settingsPath: "/tmp/pi-statusline.json",
    getLoaded: () => loadStatuslineSettings("/tmp/missing-pi-statusline.json"),
    apply() {},
  });
  const context = createMockContext({ mode: "rpc", hasUI: true });
  const command = mock.commands.get("statusline");

  await command?.handler("", context.ctx);
  assert.match(context.notifications.at(-1)?.message ?? "", /requires an interactive Pi UI/u);

  await command?.handler("settings", context.ctx);
  assert.match(context.notifications.at(-1)?.message ?? "", /Edit settings manually/u);

  await command?.handler("status", context.ctx);
  assert.match(context.notifications.at(-1)?.message ?? "", /source: built-in/u);

  await command?.handler("help", context.ctx);
  assert.match(context.notifications.at(-1)?.message ?? "", /Menu actions/u);

  await command?.handler("status extra", context.ctx);
  assert.match(context.notifications.at(-1)?.message ?? "", /does not accept trailing arguments/u);

  await command?.handler("palette", context.ctx);
  assert.match(context.notifications.at(-1)?.message ?? "", /unknown.*palette/iu);
});
