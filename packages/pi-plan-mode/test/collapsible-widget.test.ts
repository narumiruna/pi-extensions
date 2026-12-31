import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { HorizontalRule } from "@narumitw/pi-tui-kit";
import { test } from "vitest";
import { DISCUSSION_KEY_INPUT, PLAN, withDiscussion } from "./discussion-support.js";
import { createMockContext } from "./support.js";
import { createMockWidget, widgetClick } from "./widget-support.js";

const KEY = "plan-mode-plan";
const divider = (summary: string, collapsed = true) =>
  new HorizontalRule({
    label: `${collapsed ? "▸" : "▾"} Plan · ${summary}`,
    labelAlignment: "left",
  }).render(48)[0];

const planning = "Planning · Read-only · Questions";
const discussion = "Planning · Read-only · Discussion";
const ready = "Ready · Read-only · Discussion";
const discuss = "  /plan menu   Ctrl+Shift+S discuss";
const questions = "  /plan menu   Ctrl+Shift+S questions";
const actions = "  /plan actions   Ctrl+Shift+S questions";

test("launching from inactive /plan does not expand the new workflow", async () => {
  await withDiscussion(async (f) => {
    const start = f.command("");
    await f.tui.waitForOpen();
    f.tui.press("tui.select.confirm");
    await start;
    const component = createMockWidget(f.context.widgets.get(KEY));
    assert.deepEqual(component.render(48), [divider(planning), discuss]);
    assert.equal(component.handleInput, undefined);
    assert.deepEqual(widgetClick(component, 47, 1, 2, 48), { handled: true, render: true });
    assert.deepEqual(component.render(48), [
      divider(planning, false),
      "  Allowed: bash, read",
      "  Questionnaires enabled",
      discuss,
    ]);
    await f.dispatch(DISCUSSION_KEY_INPUT);
    const updated = createMockWidget(f.context.widgets.get(KEY));
    assert.deepEqual(updated.render(48), [
      divider(discussion, false),
      "  Allowed: bash, read",
      "  Questionnaires paused",
      questions,
    ]);
    assert.equal(f.context.editorText, "main draft stays here");
  });
});

test("retains compact Plan mode across interaction and ready updates, with keyboard restoration", async () => {
  await withDiscussion(
    async (f) => {
      await f.command("start");
      let component = createMockWidget(f.context.widgets.get(KEY));
      assert.deepEqual(component.render(48), [divider(planning), discuss]);
      component.dispose?.();

      await f.dispatch(DISCUSSION_KEY_INPUT);
      assert.equal(f.state().interactionMode, "discussion");
      component = createMockWidget(f.context.widgets.get(KEY));
      assert.deepEqual(component.render(48), [divider(discussion), questions]);
      component.dispose?.();
      await f.execute("plan_mode_complete", "ready", { plan: PLAN });
      await f.emit("agent_settled");
      component = createMockWidget(f.context.widgets.get(KEY));
      assert.deepEqual(component.render(48), [divider(ready), actions]);
      assert.equal(f.state().latestPlan, PLAN);
      assert.equal(JSON.stringify(f.mock.entries).includes("collapsed"), false);

      const before = f.state();
      const running = f.command("");
      await Promise.race([
        f.tui.waitForOpen(),
        running.then(() => {
          throw new Error(`Plan menu did not open: ${JSON.stringify(f.context.notifications)}`);
        }),
      ]);
      component.dispose?.();
      component = createMockWidget(f.context.widgets.get(KEY));
      const restored = component.render(48);
      assert.deepEqual(restored, [divider(ready, false), "  Questionnaires paused", actions]);
      f.tui.press("ctrl+c");
      await running;
      assert.deepEqual(f.state(), before);
      assert.deepEqual(widgetClick(component, 47, 1, restored.length, 48), { handled: true, render: true });
      assert.deepEqual(component.render(48), [divider(ready), actions]);
      component.dispose?.();
      assert.equal(widgetClick(component, 0, 0, 2, 48), undefined);
    },
    { bindings: { "tui.select.cancel": "ctrl+q" } },
  );
});

test("retains expansion on tree restoration but resets on session replacement and rejects stale input", async () => {
  await withDiscussion(async (f) => {
    await f.command("start");
    f.branch.push({ type: "custom", customType: "plan-mode-state", data: f.state() });
    const previous = createMockWidget(f.context.widgets.get(KEY));
    const height = previous.render(48).length;
    widgetClick(previous, 47, 1, height, 48);
    const expanded = previous.render(48);
    assert.equal(expanded[0], divider(planning, false));
    previous.dispose?.();

    await f.emit("session_tree");
    const remount = createMockWidget(f.context.widgets.get(KEY));
    assert.deepEqual(remount.render(48), expanded);
    assert.equal(widgetClick(previous, 47, 1, height, 48), undefined);
    remount.dispose?.();

    const replacement = createMockContext({
      mode: "tui",
      sessionManager: { getBranch: () => f.branch },
    });
    Object.defineProperty(f.context.ctx, "ui", {
      get() {
        throw new Error("Replaced context UI is stale");
      },
    });
    f.replaceContext(replacement);
    await f.emit("session_start", { reason: "resume" });
    const current = createMockWidget(replacement.widgets.get(KEY));
    assert.deepEqual(current.render(48), [divider(planning), discuss]);
    assert.equal(widgetClick(remount, 47, 1, height, 48), undefined);
    await f.emit("session_shutdown", {}, f.context.ctx);
    assert.deepEqual(current.render(48), [divider(planning), discuss]);
    assert.equal(f.state().enabled, true);
  });
});

const nativeTools = ["read", "write", "edit", "bash"].map((name) => ({
  name,
  sourceInfo: { source: "builtin", scope: "builtin", path: `builtin:${name}` },
}));

test("shows the draft exception only after automatic admission and while editing is available", async () => {
  await withDiscussion(async (f) => {
    const frame = () => createMockWidget(f.context.widgets.get(KEY)).render(48);
    f.mock.rawPi.getAllTools = () => nativeTools;
    await f.command("start");
    assert.equal(f.state().draft?.status, "pending");
    assert.equal(frame()[0], divider(planning));
    await f.emit("context_with_system", { messages: [] });
    const draft = f.state().draft;
    assert.ok(draft);
    assert.equal(draft.status, "active");
    const path = join((f.context.ctx as ExtensionContext).cwd, "pi-plan-mode", "drafts", draft.workflowId, "plan.md");
    const write = () => f.emit("tool_call", { toolName: "write", toolCallId: "write", input: { path } });
    assert.equal(frame()[0], divider("Planning · Draft only · Questions"));
    await f.dispatch(DISCUSSION_KEY_INPUT);
    assert.equal(frame()[0], divider("Planning · Draft only · Discussion"));
    const activeTools = f.mock.rawPi.getActiveTools();
    f.mock.rawPi.setActiveTools(activeTools.filter((name) => name !== "write" && name !== "edit"));
    await f.dispatch(DISCUSSION_KEY_INPUT);
    assert.equal(frame()[0], divider(planning));
    assert.partialDeepStrictEqual(await write(), { block: true });
    f.mock.rawPi.setActiveTools(activeTools);
    await f.dispatch(DISCUSSION_KEY_INPUT);
    assert.equal(frame()[0], divider("Planning · Draft only · Discussion"));
    assert.equal(await write(), undefined);
    await writeFile(path, PLAN);
    await f.emit("tool_execution_end", { toolName: "write", toolCallId: "write", isError: false });
    await f.execute("plan_mode_complete", "ready", {});
    assert.deepEqual(frame(), [divider(ready), actions]);
    assert.partialDeepStrictEqual(await write(), { block: true });
    await f.emit("before_agent_start", { messageType: "user" });
    assert.equal(frame()[0], divider("Planning · Draft only · Discussion"));
  });
});

test("selecting tools explicitly keeps the whole workflow read-only", async () => {
  await withDiscussion(async (f) => {
    f.mock.rawPi.getAllTools = () => nativeTools;
    const tools = f.command("tools");
    await f.tui.waitForOpen();
    f.tui.press("tui.select.up");
    f.tui.press("tui.select.confirm");
    await tools;
    await f.emit("context_with_system", { messages: [] });
    assert.equal(f.state().workflowToolPolicy?.kind, "explicit");
    assert.equal(f.state().draft, undefined);
    assert.deepEqual(createMockWidget(f.context.widgets.get(KEY)).render(48), [divider(planning), discuss]);
  });
});
