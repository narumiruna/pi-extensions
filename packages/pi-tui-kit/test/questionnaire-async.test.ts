import assert from "node:assert/strict";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { StdinBuffer } from "@earendil-works/pi-tui";
import { test } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { runQuestionnaire } from "../src/questionnaire.js";
import { createTuiHarness } from "../src/testing/index.js";

const questions = [
  { id: "first", header: "First", prompt: "First question?", options: [{ label: "Small" }] },
  { id: "second", header: "Second", prompt: "Second question?", options: [{ label: "Small" }] },
] as const;

for (const boundary of ["prefix", "payload", "suffix", "fragmented payload", "between pastes"] as const) {
  test(`Pi terminal framing preserves Ctrl+C at ${boundary}`, async () => {
    const tui = createTuiHarness();
    const ctx = createMockContext({ mode: "tui", hasUI: true, custom: tui.custom }).ctx as ExtensionContext;
    ctx.ui.getEditorComponent = () => assert.fail("questionnaire must not consult the host custom editor");
    const running = runQuestionnaire(ctx, { questions: [questions[0]] });
    await tui.waitForOpen();
    tui.press("tui.select.down");
    tui.press("tui.select.confirm");
    const buffer = new StdinBuffer();
    const events: string[] = [];
    buffer.on("data", (data) => {
      events.push(data);
      tui.send(data);
    });
    buffer.on("paste", (text) => {
      const data = `\u001b[200~${text}\u001b[201~`;
      events.push(data);
      tui.send(data);
    });
    const start = "\u001b[200~";
    const end = "\u001b[201~";
    if (boundary === "prefix") buffer.process(`\u0003${start}text${end}`);
    else if (boundary === "suffix") buffer.process(`${start}text${end}\u0003`);
    else if (boundary === "between pastes") buffer.process(`${start}one${end}\u0003${start}two${end}`);
    else if (boundary === "payload") buffer.process(`${start}a\u0003b${end}`);
    else {
      for (const chunk of ["\u001b[2", "00~a", "\u0003", "b\u001b[20", "1~"]) buffer.process(chunk);
    }
    buffer.clear();
    if (boundary === "payload" || boundary === "fragmented payload") {
      assert.deepEqual(events, [`${start}a\u0003b${end}`]);
      assert.equal(tui.isOpen, true);
      tui.press("tui.input.submit");
      const result = await running;
      assert.equal(result.kind, "submitted");
      if (result.kind === "submitted") assert.equal(result.answers[0]?.answer, "a\u0003b");
    } else {
      assert.ok(events.includes("\u0003"), "outside-paste Ctrl+C is a standalone component event");
      assert.deepEqual(await running, { kind: "closed", reason: "close" });
    }
  });
}
