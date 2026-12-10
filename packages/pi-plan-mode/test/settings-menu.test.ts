import assert from "node:assert/strict";
import { access, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolInfo } from "@earendil-works/pi-coding-agent";
import { KeybindingsManager, TUI_KEYBINDINGS, visibleWidth } from "@earendil-works/pi-tui";
import { createRpcHarness, createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { test } from "vitest";
import { builtinTool, createMockContext, extensionTool } from "../../../test/support.js";
import { type PlanModeSettings, updatePlanModeSettings } from "../src/settings.js";
import { showPlanModeSettings } from "../src/settings-menu.js";
import { nativeTool } from "./tool-exposure-support.js";

const AVAILABLE_MODELS = [
  { provider: "provider-one", id: "model-one", name: "General model" },
  { provider: "provider-two", id: "model-two", name: "Specialist model" },
];

async function withSettingsMenu(
  run: (fixture: {
    settingsPath: string;
    tui: ReturnType<typeof createTuiHarness>;
    ctx: ReturnType<typeof createMockContext>["ctx"];
    notifications: ReturnType<typeof createMockContext>["notifications"];
    saved: PlanModeSettings[];
  }) => Promise<void>,
  tuiOptions: Parameters<typeof createTuiHarness>[0] = {},
) {
  const directory = await mkdtemp(join(tmpdir(), "pi-plan-mode-settings-menu-"));
  const settingsPath = join(directory, "pi-plan-mode.json");
  const tui = createTuiHarness({ width: 72, rows: 24, ...tuiOptions });
  const context = createMockContext({
    cwd: directory,
    mode: "tui",
    hasUI: true,
    custom: tui.custom,
    modelRegistry: { getAvailable: () => AVAILABLE_MODELS },
  });
  const saved: PlanModeSettings[] = [];
  try {
    await run({ settingsPath, tui, ctx: context.ctx, notifications: context.notifications, saved });
  } finally {
    tui.dispose();
    await rm(directory, { recursive: true, force: true });
  }
}

function menuOptions(
  settingsPath: string,
  saved: PlanModeSettings[],
  overrides: Partial<Parameters<typeof showPlanModeSettings>[1]> = {},
) {
  return {
    settingsPath,
    tools: [builtinTool("read"), builtinTool("write"), extensionTool("custom")] as ToolInfo[],
    signal: new AbortController().signal,
    isCurrent: () => true,
    onSaved: (settings: PlanModeSettings) => saved.push(settings),
    ...overrides,
  };
}

test("native callable tools can be selected and saved with remapped TUI keys", async () => {
  await withSettingsMenu(
    async ({ settingsPath, tui, ctx, saved }) => {
      const running = showPlanModeSettings(
        ctx,
        menuOptions(settingsPath, saved, {
          tools: [nativeTool("mcp__docs__read", "codemode"), nativeTool("secret", "hidden")],
          activeToolNames: ["secret"],
        }),
      );
      try {
        await tui.waitForOpen();
        tui.press("tui.select.down");
        tui.send("\u001bs");
        await tui.waitForPending();
        await tui.waitForOpen();
        assert.match(tui.render().join("\n"), /callable via other tools/);
        tui.press("tui.select.down");
        assert.match(tui.render().join("\n"), /Hidden in Pi/);
        tui.press("tui.select.up");
        tui.send("\u001bs");
        await tui.waitForPending();
        await tui.waitForOpen();
        assert.deepEqual(saved.at(-1)?.defaultPlanTools, ["mcp__docs__read"]);
        assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")).defaultPlanTools, ["mcp__docs__read"]);
      } finally {
        tui.press("ctrl+c");
        await running;
      }
    },
    {
      keybindings: new KeybindingsManager(TUI_KEYBINDINGS, {
        "tui.select.confirm": "alt+s",
        "tui.select.cancel": "alt+q",
      }),
    },
  );
});

test("native callable selection rolls back a failed save and preserves unknown fields on retry", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, saved, notifications }) => {
    const original = JSON.stringify({ defaultPlanTools: [], retained: { value: true } });
    await writeFile(settingsPath, original);
    let attempt = 0;
    const running = showPlanModeSettings(
      ctx,
      menuOptions(settingsPath, saved, {
        tools: [nativeTool("mcp__docs__read", "deferred")],
        activeToolNames: [],
        updateSettings: async (patch, options) => {
          if (attempt++ === 0) throw new Error("disk full");
          return updatePlanModeSettings(patch, options);
        },
      }),
    );
    try {
      await tui.waitForOpen();
      tui.press("tui.select.down");
      tui.press("tui.select.confirm");
      await tui.waitForPending();
      await tui.waitForOpen();
      tui.press("tui.select.confirm");
      await tui.waitForPending();
      await tui.waitForOpen();
      assert.equal(await readFile(settingsPath, "utf8"), original);
      assert.deepEqual(saved, []);
      assert.match(tui.render().join("\n"), /\[ \] mcp__docs__read/);
      assert.match(notifications.at(-1)?.message ?? "", /Could not save/);
      tui.press("tui.select.confirm");
      await tui.waitForPending();
      await tui.waitForOpen();
      assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), {
        defaultPlanTools: ["mcp__docs__read"],
        retained: { value: true },
      });
    } finally {
      tui.press("ctrl+c");
      await running;
    }
  });
});

test("Plan settings show the pane default without materializing a missing file", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, saved }) => {
    const running = showPlanModeSettings(ctx, menuOptions(settingsPath, saved));
    await tui.waitForOpen();
    const frame = tui.render().join("\n");
    assert.match(frame, /Plan Mode Settings/);
    assert.match(frame, /Plan thinking\s+inherit/);
    assert.match(frame, /Plan policy tools\s+Automatic safe built-ins/);
    assert.match(frame, /Plan reinjection\s+Off — conversation history only/);
    assert.match(frame, /Fresh model\s+same as plan/);
    assert.match(frame, /Fresh thinking\s+same as plan/);
    assert.match(frame, /Export destination\s+PLAN\.md/);
    assert.match(frame, /Plan mode shortcut\s+none/);
    assert.match(frame, /Remember interaction mode\s+off/);
    assert.match(frame, /Plan pane\s+right/);
    assert.ok(tui.render(34).every((line) => visibleWidth(line) <= 34));
    await assert.rejects(access(settingsPath));

    tui.press("ctrl+c");
    await running;
    assert.deepEqual(saved, []);
    await assert.rejects(access(settingsPath));
  });
});

test("Plan pane settings cycle and keep the previous placement on save failure", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, saved, notifications }) => {
    const original = JSON.stringify({ retained: { value: true } });
    await writeFile(settingsPath, original);
    let attempt = 0;
    const running = showPlanModeSettings(
      ctx,
      menuOptions(settingsPath, saved, {
        updateSettings: async (patch, options) => {
          if (attempt++ === 0) throw new Error("disk full");
          return updatePlanModeSettings(patch, options);
        },
      }),
    );
    try {
      await tui.waitForOpen();
      for (let index = 0; index < 9; index += 1) tui.press("tui.select.down");
      tui.press("tui.select.confirm");
      await tui.waitForPending();
      await tui.waitForOpen();
      assert.equal(await readFile(settingsPath, "utf8"), original);
      assert.equal(saved.length, 0);
      assert.match(tui.render().join("\n"), /Plan pane\s+right/u);
      assert.match(notifications.at(-1)?.message ?? "", /Could not save/u);
      for (const planPane of ["left", "floating", "off", "right"]) {
        tui.press("tui.select.confirm");
        await tui.waitForPending();
        await tui.waitForOpen();
        assert.equal(saved.at(-1)?.planPane, planPane);
        assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), { retained: { value: true }, planPane });
      }
    } finally {
      tui.press("ctrl+c");
      await running;
    }
  });
});

test("Plan settings save thinking immediately for the next workflow", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, saved }) => {
    const running = showPlanModeSettings(ctx, menuOptions(settingsPath, saved));
    await tui.waitForOpen();
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();

    assert.equal((JSON.parse(await readFile(settingsPath, "utf8")) as { thinkingLevel: string }).thinkingLevel, "off");
    assert.equal(saved.at(-1)?.thinkingLevel, "off");
    assert.match(tui.render().join("\n"), /Plan thinking\s+off/);
    tui.press("ctrl+c");
    await running;
  });
});

test("Fresh runtime defaults save a model and thinking level, then reset the model", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, saved }) => {
    const running = showPlanModeSettings(ctx, menuOptions(settingsPath, saved));
    await tui.waitForOpen();
    for (let index = 0; index < 3; index += 1) tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Fresh implementation model/u);
    assert.match(tui.render().join("\n"), /Same as plan/u);
    tui.press("tui.select.down");
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.deepEqual(saved.at(-1)?.defaultImplementationModel, {
      provider: "provider-two",
      modelId: "model-two",
    });
    assert.match(tui.render().join("\n"), /Fresh model\s+model-two \[provider-two\]/u);

    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(saved.at(-1)?.defaultImplementationThinkingLevel, "off");
    assert.match(tui.render().join("\n"), /Fresh thinking\s+off/u);
    assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), {
      defaultImplementationModel: { provider: "provider-two", modelId: "model-two" },
      defaultImplementationThinkingLevel: "off",
    });

    tui.press("tui.select.up");
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    tui.press("tui.select.up");
    tui.press("tui.select.up");
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(saved.at(-1)?.defaultImplementationModel, undefined);
    assert.match(tui.render().join("\n"), /Fresh model\s+same as plan/u);
    assert.equal(Object.hasOwn(JSON.parse(await readFile(settingsPath, "utf8")), "defaultImplementationModel"), false);
    tui.press("ctrl+c");
    await running;
  });
});

test("Unavailable configured fresh models display a sanitized same-as-plan fallback", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, saved }) => {
    await writeFile(
      settingsPath,
      JSON.stringify({
        defaultImplementationModel: {
          provider: "missing\u001b[31m-provider",
          modelId: "missing\u202e-model",
        },
      }),
    );
    const running = showPlanModeSettings(ctx, menuOptions(settingsPath, saved));
    await tui.waitForOpen();
    const frame = tui.render(160).join("\n");
    assert.match(frame, /Fresh model\s+same as plan .* unavailable/u);
    assert.match(frame, /missing-provider/u);
    assert.equal(frame.includes("\u202e"), false);
    assert.ok(tui.render(34).every((line) => visibleWidth(line) <= 34));
    tui.press("ctrl+c");
    await running;
    assert.deepEqual(saved, []);
    assert.equal(
      (
        JSON.parse(await readFile(settingsPath, "utf8")) as {
          defaultImplementationModel: { modelId: string };
        }
      ).defaultImplementationModel.modelId,
      "missing\u202e-model",
    );
  });
});

test("Default tools distinguish automatic, explicit empty, user risk, blocked rows, and reset", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, saved }) => {
    const running = showPlanModeSettings(ctx, menuOptions(settingsPath, saved));
    await tui.waitForOpen();
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    let frame = tui.render().join("\n");
    assert.match(frame, /Default Plan policy allowlist/);
    assert.match(frame, /user risk/i);
    assert.match(frame, /Use automatic safe built-ins/);
    tui.press("tui.select.down");
    assert.match(tui.render().join("\n"), /Blocked by Plan-mode policy/i);
    tui.press("tui.select.up");

    // Automatic selects read. Turning it off creates an explicit empty override.
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.deepEqual(saved.at(-1)?.defaultPlanTools, []);
    assert.deepEqual(
      (JSON.parse(await readFile(settingsPath, "utf8")) as { defaultPlanTools: string[] }).defaultPlanTools,
      [],
    );
    tui.press("tui.select.cancel");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Plan policy tools\s+No optional tools/);

    // Reopen and choose the pinned reset action after the three tool rows.
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    for (let index = 0; index < 3; index += 1) tui.press("tui.select.down");
    frame = tui.render().join("\n");
    assert.match(frame, /Use automatic safe built-ins/);
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(saved.at(-1)?.defaultPlanTools, undefined);
    assert.equal(Object.hasOwn(JSON.parse(await readFile(settingsPath, "utf8")), "defaultPlanTools"), false);
    tui.press("ctrl+c");
    await running;
  });
});

test("Default tools retain configured names without colliding with settings actions", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, saved }) => {
    await writeFile(settingsPath, '{"defaultPlanTools":["reset-tools"]}\n');
    const running = showPlanModeSettings(ctx, menuOptions(settingsPath, saved));
    await tui.waitForOpen();
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    for (let index = 0; index < 3; index += 1) tui.press("tui.select.down");
    const frame = tui.render().join("\n");
    assert.match(frame, /reset-tools.*pending registration/is);
    assert.match(frame, /Retained and resolved before the first request/i);
    tui.press("ctrl+c");
    await running;
    assert.deepEqual(
      (JSON.parse(await readFile(settingsPath, "utf8")) as { defaultPlanTools: string[] }).defaultPlanTools,
      ["reset-tools"],
    );
  });
});

test("Plan reinjection cycles outcomes and export destination saves, previews, resets, and cancels", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, saved }) => {
    const running = showPlanModeSettings(ctx, menuOptions(settingsPath, saved));
    await tui.waitForOpen();
    tui.press("tui.select.down");
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(saved.at(-1)?.implementationPlanRetention, "clear-after-first-run");
    assert.match(tui.render().join("\n"), /Plan reinjection\s+Through first implementation run/);

    for (let index = 0; index < 3; index += 1) tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    const frame = tui.render().join("\n");
    assert.match(frame, /Export destination/i);
    assert.match(frame, /PLAN\.md/);
    assert.match(
      tui.render(240).join("\n"),
      new RegExp(settingsPath.replace("pi-plan-mode.json", "PLAN.md").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")),
    );
    tui.type("docs/PLAN.md");
    tui.press("tui.input.submit");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(saved.at(-1)?.defaultPlanExportPath, "docs/PLAN.md");
    assert.match(tui.render().join("\n"), /Export destination\s+docs\/PLAN\.md/);

    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    tui.press("tui.input.submit");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(saved.at(-1)?.defaultPlanExportPath, undefined);
    assert.match(tui.render().join("\n"), /Export destination\s+PLAN\.md/);

    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    tui.type("cancelled.md");
    tui.press("tui.select.cancel");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(saved.at(-1)?.defaultPlanExportPath, undefined);
    tui.press("ctrl+c");
    await running;
  });
});

test("Plan mode shortcut saves and resets with explicit reload guidance", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, notifications, saved }) => {
    const running = showPlanModeSettings(ctx, menuOptions(settingsPath, saved));
    await tui.waitForOpen();
    for (let index = 0; index < 6; index += 1) tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Loaded at startup: none/);
    assert.match(tui.render().join("\n"), /\/reload/);
    tui.type("ctrl+shift+p");
    tui.press("tui.input.submit");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(saved.at(-1)?.toggleShortcut, "ctrl+shift+p");
    const writtenShortcut = JSON.parse(await readFile(settingsPath, "utf8")) as {
      toggleShortcut?: string;
    };
    assert.equal(writtenShortcut.toggleShortcut, "ctrl+shift+p");
    assert.match(tui.render().join("\n"), /Plan mode shortcut\s+ctrl\+shift\+p/);
    assert.match(notifications.at(-1)?.message ?? "", /saved.*\/reload/i);

    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    const pending = tui.render().join("\n");
    assert.match(pending, /Configured: ctrl\+shift\+p/);
    assert.match(pending, /Loaded at startup: none/);
    tui.press("tui.input.submit");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(saved.at(-1)?.toggleShortcut, undefined);
    const resetFile = JSON.parse(await readFile(settingsPath, "utf8")) as Record<string, unknown>;
    assert.equal(Object.hasOwn(resetFile, "toggleShortcut"), false);
    assert.match(tui.render().join("\n"), /Plan mode shortcut\s+none/);
    assert.match(notifications.at(-1)?.message ?? "", /saved.*\/reload/i);
    assert.doesNotMatch(notifications.at(-1)?.message ?? "", /no global shortcut/i);
    tui.press("ctrl+c");
    await running;
  });
});

test("interaction shortcut edits are independent and show the previous startup value until reload", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, saved, notifications }) => {
    await writeFile(settingsPath, '{"toggleShortcut":"ctrl+alt+p","retained":true}');
    const running = showPlanModeSettings(
      ctx,
      menuOptions(settingsPath, saved, {
        startupInteractionShortcut: "shift+ctrl+s",
      }),
    );
    const open = async () => {
      tui.press("tui.select.confirm");
      await tui.waitForPending();
      await tui.waitForOpen();
    };
    await tui.waitForOpen();
    for (let index = 0; index < 7; index += 1) tui.press("tui.select.down");
    await open();
    assert.match(tui.render().join("\n"), /Configured: Default \(Ctrl\+Shift\+S\)/u);
    tui.type("f2");
    tui.press("tui.input.submit");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), {
      toggleShortcut: "ctrl+alt+p",
      retained: true,
      interactionShortcut: "f2",
    });
    assert.match(notifications.at(-1)?.message ?? "", /saved.*\/reload/iu);
    await open();
    const pending = tui.render().join("\n");
    assert.match(pending, /Configured: F2/u);
    assert.match(pending, /Loaded at startup: Ctrl\+Shift\+S/u);
    tui.type("ctrl+shift+ss");
    tui.press("tui.input.submit");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(notifications.at(-1)?.message ?? "", /Enter a valid Pi function key/u);
    assert.equal(saved.length, 1);
    tui.send("\u007f");
    tui.press("tui.input.submit");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.equal(saved.at(-1)?.interactionShortcut, "shift+ctrl+s");
    assert.equal(JSON.parse(await readFile(settingsPath, "utf8")).interactionShortcut, "shift+ctrl+s");

    await open();
    tui.press("tui.input.submit");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), {
      toggleShortcut: "ctrl+alt+p",
      retained: true,
    });
    tui.press("ctrl+c");
    await running;
  });
});

test("RPC saves the TUI interaction shortcut without reporting it as active", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-plan-interaction-shortcut-rpc-"));
  const settingsPath = join(directory, "pi-plan-mode.json");
  try {
    const rpc = createRpcHarness([
      { kind: "select", response: "Interaction shortcut (Default (Ctrl+Shift+S))" },
      { kind: "input", response: " CTRL+SHIFT+P " },
      { kind: "select", response: undefined },
    ]);
    const context = createMockContext({ cwd: directory, mode: "rpc", hasUI: true, ...rpc.ui });
    const saved: PlanModeSettings[] = [];
    await showPlanModeSettings(context.ctx, menuOptions(settingsPath, saved));
    rpc.assertConsumed();
    assert.equal(saved.at(-1)?.interactionShortcut, "shift+ctrl+p");
    assert.match(rpc.dialogs[1]?.title ?? "", /Not available in RPC/u);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("shortcut input preserves paste, editing, failure, and remapped cancellation", async () => {
  await withSettingsMenu(
    async ({ settingsPath, tui, ctx, notifications, saved }) => {
      const original = '{"toggleShortcut":"ctrl+alt+p"}\n';
      await writeFile(settingsPath, original);
      const running = showPlanModeSettings(
        ctx,
        menuOptions(settingsPath, saved, {
          startupToggleShortcut: "ctrl+alt+p",
          updateSettings: async () => {
            throw new Error("disk full");
          },
        }),
      );
      await tui.waitForOpen();
      for (let index = 0; index < 6; index += 1) tui.press("tui.select.down");
      tui.press("tui.select.confirm");
      await tui.waitForPending();
      await tui.waitForOpen();
      assert.match(tui.render().join("\n"), /Loaded at startup: ctrl\+alt\+p/);
      assert.ok(tui.render(26).every((line) => visibleWidth(line) <= 26));
      tui.resize({ width: 72 });
      tui.send("\u001b[200~ctrl+alt+x\u001b[201~");
      tui.send("\u007f");
      tui.type("y");
      assert.match(tui.render().join("\n"), /ctrl\+alt\+y/);
      tui.press("tui.input.submit");
      await tui.waitForPending();
      await tui.waitForOpen();
      assert.match(notifications.at(-1)?.message ?? "", /Could not save.*previous value remains/);
      assert.ok(notifications.every(({ message }) => !/shortcut.*saved/i.test(message)));
      assert.deepEqual(saved, []);
      assert.equal(await readFile(settingsPath, "utf8"), original);
      tui.send("\u001bq");
      await tui.waitForPending();
      await tui.waitForOpen();
      assert.match(tui.render().join("\n"), /Plan mode shortcut\s+ctrl\+alt\+p/);
      tui.press("ctrl+c");
      await running;
    },
    {
      keybindings: new KeybindingsManager(TUI_KEYBINDINGS, {
        "tui.select.cancel": "alt+q",
      }),
    },
  );
});

test("RPC shortcut saves and clears explain that TUI bindings require reload", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-plan-shortcut-rpc-"));
  const settingsPath = join(directory, "pi-plan-mode.json");
  try {
    const rpc = createRpcHarness([
      { kind: "select", response: "Plan mode shortcut (none)" },
      { kind: "input", response: "ctrl+alt+p" },
      { kind: "select", response: "Plan mode shortcut (ctrl+alt+p)" },
      { kind: "input", response: "" },
      { kind: "select", response: undefined },
    ]);
    const context = createMockContext({ mode: "rpc", hasUI: true, ...rpc.ui });
    const saved: PlanModeSettings[] = [];
    await showPlanModeSettings(context.ctx, menuOptions(settingsPath, saved));
    rpc.assertConsumed();
    assert.equal(saved[0]?.toggleShortcut, "ctrl+alt+p");
    assert.equal(saved[1]?.toggleShortcut, undefined);
    const successes = context.notifications.filter(({ level }) => level === "info");
    assert.equal(successes.length, 2);
    assert.ok(successes.every(({ message }) => /saved.*\/reload.*current binding is unchanged/i.test(message)));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("long export previews stay within narrow terminal widths", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, saved }) => {
    const longPath = `plans/${"nested-".repeat(16)}PLAN.md`;
    await writeFile(settingsPath, JSON.stringify({ defaultPlanExportPath: longPath }));
    const running = showPlanModeSettings(ctx, menuOptions(settingsPath, saved));
    await tui.waitForOpen();
    for (let index = 0; index < 5; index += 1) tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /nested-/);
    assert.ok(tui.render(26).every((line) => visibleWidth(line) <= 26));
    tui.press("tui.select.cancel");
    await tui.waitForPending();
    await tui.waitForOpen();
    tui.press("ctrl+c");
    await running;
  });
});

test("Invalid Plan settings are read-only and save failures roll back displayed values", async () => {
  await withSettingsMenu(async ({ settingsPath, tui, ctx, notifications, saved }) => {
    await writeFile(settingsPath, "{mock-sensitive-token");
    let running = showPlanModeSettings(ctx, menuOptions(settingsPath, saved));
    await tui.waitForOpen();
    const invalid = tui.render().join("\n");
    assert.match(invalid, /Read only/);
    assert.doesNotMatch(invalid, /mock-sensitive-token/);
    tui.press("ctrl+c");
    await running;
    assert.equal(await readFile(settingsPath, "utf8"), "{mock-sensitive-token");

    await writeFile(settingsPath, '{"defaultPlanExportPath":"bad\\u001bpath"}');
    running = showPlanModeSettings(ctx, menuOptions(settingsPath, saved));
    await tui.waitForOpen();
    const controlInvalid = tui.render().join("\n");
    assert.match(controlInvalid, /Read only/);
    assert.doesNotMatch(controlInvalid, /bad.*path/is);
    tui.press("ctrl+c");
    await running;

    await rm(settingsPath);
    running = showPlanModeSettings(
      ctx,
      menuOptions(settingsPath, saved, {
        updateSettings: async () => {
          throw new Error("disk full\u001b]52;c;terminal-payload\u0007");
        },
      }),
    );
    await tui.waitForOpen();
    tui.press("tui.select.confirm");
    await tui.waitForPending();
    await tui.waitForOpen();
    assert.match(tui.render().join("\n"), /Plan thinking\s+inherit/);
    const message = notifications.at(-1)?.message ?? "";
    assert.match(message, /previous value remains/i);
    assert.equal(
      [...message].some((character) => {
        const code = character.charCodeAt(0);
        return code <= 31 || (code >= 127 && code <= 159);
      }),
      false,
    );
    tui.press("ctrl+c");
    await running;
  });
});

test("RPC Settings persists native callable selection and keeps hidden tools unavailable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-plan-native-settings-rpc-"));
  const settingsPath = join(directory, "pi-plan-mode.json");
  try {
    const rpc = createRpcHarness([
      { kind: "select", response: "Plan policy tools (Automatic safe built-ins)" },
      { kind: "select", response: "[ ] mcp__docs__read" },
      { kind: "select", response: undefined },
    ]);
    const context = createMockContext({ cwd: directory, mode: "rpc", hasUI: true, ...rpc.ui });
    const saved: PlanModeSettings[] = [];
    await showPlanModeSettings(
      context.ctx,
      menuOptions(settingsPath, saved, {
        tools: [nativeTool("mcp__docs__read", "deferred"), nativeTool("secret", "hidden")],
        activeToolNames: ["secret"],
      }),
    );
    rpc.assertConsumed();
    assert.deepEqual(saved.at(-1)?.defaultPlanTools, ["mcp__docs__read"]);
    assert.ok(rpc.dialogs[1]?.options?.some((option) => /^\[-\] secret \(unavailable: Hidden in Pi/.test(option)));
    assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")).defaultPlanTools, ["mcp__docs__read"]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("RPC can turn remembering interaction mode on and off without clearing the saved choice", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-plan-remember-interaction-rpc-"));
  const settingsPath = join(directory, "pi-plan-mode.json");
  try {
    await writeFile(settingsPath, '{"lastInteractionMode":"discussion","retained":true}');
    const rpc = createRpcHarness([
      { kind: "select", response: "Remember interaction mode (off)" },
      { kind: "select", response: "Remember interaction mode (on)" },
      { kind: "select", response: undefined },
    ]);
    const context = createMockContext({ mode: "rpc", hasUI: true, ...rpc.ui });
    const saved: PlanModeSettings[] = [];
    await showPlanModeSettings(context.ctx, menuOptions(settingsPath, saved));
    rpc.assertConsumed();
    assert.deepEqual(
      saved.map((settings) => settings.rememberInteractionMode),
      [true, false],
    );
    assert.deepEqual(JSON.parse(await readFile(settingsPath, "utf8")), {
      lastInteractionMode: "discussion",
      retained: true,
      rememberInteractionMode: false,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("RPC Settings changes retention and export destination with the same flat navigation", async () => {
  const directory = await mkdtemp(join(tmpdir(), "pi-plan-mode-settings-rpc-"));
  const settingsPath = join(directory, "pi-plan-mode.json");
  try {
    const rpc = createRpcHarness([
      {
        kind: "select",
        options: [
          "Plan thinking (inherit)",
          "Plan policy tools (Automatic safe built-ins)",
          "Plan reinjection (Off — conversation history only)",
          "Fresh model (same as plan)",
          "Fresh thinking (same as plan)",
          "Export destination (PLAN.md)",
          "Plan mode shortcut (none)",
          "Interaction shortcut (Default (Ctrl+Shift+S))",
          "Remember interaction mode (off)",
          "Back",
        ],
        response: "Plan reinjection (Off — conversation history only)",
      },
      {
        kind: "select",
        options: [
          "Plan thinking (inherit)",
          "Plan policy tools (Automatic safe built-ins)",
          "Plan reinjection (Through first implementation run)",
          "Fresh model (same as plan)",
          "Fresh thinking (same as plan)",
          "Export destination (PLAN.md)",
          "Plan mode shortcut (none)",
          "Interaction shortcut (Default (Ctrl+Shift+S))",
          "Remember interaction mode (off)",
          "Back",
        ],
        response: "Export destination (PLAN.md)",
      },
      {
        kind: "input",
        placeholder: "PLAN.md",
        response: "rpc/PLAN.md",
      },
      {
        kind: "select",
        options: [
          "Plan thinking (inherit)",
          "Plan policy tools (Automatic safe built-ins)",
          "Plan reinjection (Through first implementation run)",
          "Fresh model (same as plan)",
          "Fresh thinking (same as plan)",
          "Export destination (rpc/PLAN.md)",
          "Plan mode shortcut (none)",
          "Interaction shortcut (Default (Ctrl+Shift+S))",
          "Remember interaction mode (off)",
          "Back",
        ],
        response: undefined,
      },
    ]);
    const context = createMockContext({ cwd: directory, mode: "rpc", hasUI: true, ...rpc.ui });
    const saved: PlanModeSettings[] = [];
    await showPlanModeSettings(context.ctx, menuOptions(settingsPath, saved));
    rpc.assertConsumed();
    assert.equal(saved.at(-1)?.implementationPlanRetention, "clear-after-first-run");
    assert.equal(saved.at(-1)?.defaultPlanExportPath, "rpc/PLAN.md");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Plan settings adapt to RPC cancellation and disposal aborts an in-flight save", async () => {
  const rpc = createRpcHarness([
    {
      kind: "select",
      options: [
        "Plan thinking (inherit)",
        "Plan policy tools (Automatic safe built-ins)",
        "Plan reinjection (Off — conversation history only)",
        "Fresh model (same as plan)",
        "Fresh thinking (same as plan)",
        "Export destination (PLAN.md)",
        "Plan mode shortcut (none)",
        "Interaction shortcut (Default (Ctrl+Shift+S))",
        "Remember interaction mode (off)",
        "Back",
      ],
      response: undefined,
    },
  ]);
  const rpcContext = createMockContext({ mode: "rpc", hasUI: true, ...rpc.ui });
  await showPlanModeSettings(
    rpcContext.ctx,
    menuOptions("/tmp/pi-plan-mode.json", [], { tools: [builtinTool("read")] as ToolInfo[] }),
  );
  rpc.assertConsumed();

  await withSettingsMenu(async ({ settingsPath, tui, ctx, notifications, saved }) => {
    let started!: () => void;
    const saveStarted = new Promise<void>((resolve) => {
      started = resolve;
    });
    const running = showPlanModeSettings(
      ctx,
      menuOptions(settingsPath, saved, {
        updateSettings: async (_patch, updateOptions) => {
          started();
          const signal = updateOptions?.signal;
          return new Promise((_resolve, reject) => {
            signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        },
      }),
    );
    await tui.waitForOpen();
    tui.press("tui.select.confirm");
    await saveStarted;
    tui.dispose();
    await running;
    assert.deepEqual(saved, []);
    assert.deepEqual(notifications, []);
  });
});
