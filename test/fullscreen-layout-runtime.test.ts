import assert from "node:assert/strict";
import { type ExtensionCommandContext, initTheme } from "@earendil-works/pi-coding-agent";
import { stripTerminalSequences, Text } from "@earendil-works/pi-tui";
import { test, vi } from "vitest";
import { runBtwFullscreen } from "../packages/pi-btw/src/fullscreen-ui.js";
import { createPlanPaneController } from "../packages/pi-plan-mode/src/plan-pane.js";
import { createPlanPaneHost } from "../packages/pi-plan-mode/test/plan-pane-support.js";
import { createMockContext } from "./support.js";

test.each(["kept", "removed", "requested", "moved"])("Plan pane %s while BTW owns fullscreen", async (scenario) => {
  initTheme("dark");
  const terminal = createPlanPaneHost();
  const ctx: ExtensionCommandContext = createMockContext({ mode: "tui", custom: terminal.custom }).ctx;
  ctx.ui.setWidget = terminal.setWidget;
  const plan = createPlanPaneController();
  const frame = () => terminal.render().map(stripTerminalSequences).join("\n");
  const show = () => plan.update(ctx, "left", "# Project plan");
  const stop = vi.spyOn(terminal.host, "stop");
  const ready = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  let close: (() => void) | undefined;
  let running: Promise<void> | undefined;
  try {
    terminal.resize(200, 24);
    if (scenario !== "requested") {
      show();
      await Promise.resolve();
      assert.match(frame(), /Project plan/u);
    }
    running = runBtwFullscreen(
      ctx,
      async (side) => {
        const page = (label: string) =>
          side.ui.custom<void>((_tui, _theme, _keys, done) => {
            close = done;
            return new Text(label, 0, 0);
          });
        await page("Side question");
        if (scenario === "removed" || scenario === "moved") {
          const answer = page("Side answer");
          second.resolve();
          await answer;
        }
      },
      { layout: "right-pane", onSplitReady: ready.resolve },
    );
    await Promise.race([ready.promise, running]);
    assert.match(frame(), /Side question/u);
    if (scenario === "removed") plan.reset();
    if (scenario === "requested") show();
    if (scenario === "moved") plan.update(ctx, "right", "# Moved plan");
    await Promise.resolve();
    const nested = frame();
    assert.match(nested, /Side question/u);
    if (scenario !== "kept") assert.doesNotMatch(nested, /Project plan/u);
    assert.ok(close);
    close();
    if (scenario === "removed" || scenario === "moved") {
      await Promise.race([second.promise, running]);
      await new Promise<void>((resolve) => setImmediate(resolve));
      assert.match(frame(), /Side answer/u);
      close();
    }
    await running;
    await Promise.resolve();
    const restored = frame();
    assert.doesNotMatch(restored, /Side question|Side answer/u);
    if (scenario === "moved") assert.match(restored, /Moved plan/u);
    else if (scenario === "removed") assert.doesNotMatch(restored, /Project plan/u);
    else assert.match(restored, /Project plan/u);
    assert.equal(terminal.host.getFocusedComponent(), terminal.editor);
    assert.equal(terminal.editor.getExpandedText(), "main draft");
    assert.equal(terminal.transcript.primary, true);
    plan.reset();
    assert.equal(Reflect.get(terminal.host, "layoutRoot"), terminal.root);
    assert.equal(stop.mock.calls.length, 0);
  } finally {
    close?.();
    await running?.catch(() => {});
    plan.reset();
    terminal.stop();
  }
});
