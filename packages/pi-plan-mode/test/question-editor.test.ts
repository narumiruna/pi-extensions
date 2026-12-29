import assert from "node:assert/strict";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { test } from "vitest";
import { askPlanModeQuestions } from "../src/question-tool.js";
import { createMockContext } from "./support.js";

test("Plan questions use the built-in editor without consulting a host custom editor or changing the main editor", async () => {
  const tui = createTuiHarness();
  const ctx = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom }).ctx as ExtensionContext;
  ctx.ui.getEditorComponent = () => assert.fail("Plan questions must not consult the host custom editor");
  ctx.ui.setEditorText = () => assert.fail("must not change main editor text");
  ctx.ui.setEditorComponent = () => assert.fail("must not replace main editor");
  const running = askPlanModeQuestions(
    [{ id: "scope", header: "Scope", question: "How broad?", options: [{ label: "Small" }, { label: "Broad" }] }],
    ctx,
  );
  await tui.waitForOpen();
  tui.press("tui.select.down");
  tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  tui.type("  answer  ");
  tui.press("tui.input.submit");
  assert.equal(tui.isOpen, false);
  assert.deepEqual(await running, [
    { id: "scope", header: "Scope", question: "How broad?", answer: "  answer  ", wasCustom: true },
  ]);
});
