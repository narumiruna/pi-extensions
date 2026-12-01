import assert from "node:assert/strict";
import { type ExtensionContext, SessionManager, type Theme } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { ACTIVITY_ENTRY_TYPE, createActivityController } from "../src/activity-controller.js";
import { MessageBroker } from "../src/message-broker.js";
import { SubagentRuntime } from "../src/runtime.js";
import type { ChildRequest, ChildResult } from "../src/types.js";

const states = ["completed", "failed", "timed_out", "cancelled"] as const;

test("activity stays job-local, freezes on terminal outcomes, and releases on expiry and replacement", async () => {
  const mock = createMockPi();
  const manager = SessionManager.inMemory();
  const sibling = manager.appendCustomEntry("unrelated", {});
  const ctx: ExtensionContext = createMockContext({ mode: "tui", sessionManager: manager }).ctx;
  const theme = { fg: (_role: string, text: string) => text } as Theme;
  const renders = new Map<string, Component>();
  let clearCount = 0;
  let redrawCount = 0;
  const redraw = { requestRender: () => redrawCount++ } as unknown as TUI;
  let widget: (Component & { dispose?(): void }) | undefined;
  ctx.ui.setWidget = (_key, value) => {
    widget?.dispose?.();
    if (value === undefined) clearCount++;
    widget = typeof value === "function" ? value(redraw, theme) : undefined;
  };
  mock.rawPi.appendEntry = (type, data) => {
    const entry = manager.getEntry(manager.appendCustomEntry(type, data));
    assert.ok(entry?.type === "custom");
    const component = mock.entryRenderers.get(type)?.(entry, { expanded: true }, theme) as Component | undefined;
    if (component) renders.set((data as { jobId: string }).jobId, component);
  };
  const pending = new Map<string, { request: ChildRequest; finish: (result: ChildResult) => void }>();
  let now = 100;
  const broker = new MessageBroker({ onMessage() {} });
  const runtime = new SubagentRuntime(mock.pi, broker, {
    now: () => now,
    runChild: (request) => {
      const { promise, resolve } = Promise.withResolvers<ChildResult>();
      pending.set(request.task, { request, finish: resolve });
      const cancelled = () => resolve({ state: "cancelled", limitations: [], truncated: false });
      if (request.signal.aborted) cancelled();
      else request.signal.addEventListener("abort", cancelled, { once: true });
      return promise;
    },
  });
  const owner = createActivityController(mock.pi, runtime);
  const start = (task: string, context = ctx) => {
    const { jobId } = runtime.start({
      task,
      tools: [],
      skills: [],
      extensions: [],
      toolSources: {},
      provider: "fixture",
      model: "fixture",
      cwd: process.cwd(),
      projectTrusted: false,
      thinkingLevel: "off",
      defaultThinkingLevel: "off",
    });
    owner.attach(jobId, context);
    return jobId;
  };
  try {
    await broker.start();
    runtime.beginSession();
    owner.start(ctx);
    const ids = states.map((state) => start(state));
    owner.attach(ids[0] as string, ctx);
    await Promise.resolve();
    assert.equal(
      manager.getBranch().filter((entry) => entry.type === "custom" && entry.customType === ACTIVITY_ENTRY_TYPE).length,
      4,
    );
    assert.ok(widget);
    assert.deepEqual(widget.render(80), []);
    for (const [i, state] of states.entries()) {
      const child = pending.get(state);
      assert.ok(child?.request.onActivity);
      child.request.onActivity({ type: "tool_execution_start", toolCallId: "shared-id", toolName: `fixture-${state}` });
      assert.deepEqual(owner.view(ctx, ids[i] as string)?.getSnapshot()?.runningTools, [`fixture-${state}`]);
    }
    const savedLeaf = manager.getLeafId();
    assert.ok(savedLeaf);
    manager.branch(sibling);
    owner.navigate(ctx);
    assert.equal(owner.view(ctx, ids[0] as string), undefined);
    assert.deepEqual(renders.get(ids[0] as string)?.render(80), []);
    manager.branch(savedLeaf);
    owner.navigate(ctx);
    assert.ok(owner.view(ctx, ids[0] as string));
    assert.ok(redrawCount > 0);
    for (const [i, state] of states.entries()) {
      const jobId = ids[i] as string;
      const child = pending.get(state);
      assert.ok(child);
      if (state === "cancelled") await runtime.cancel(jobId);
      else child.finish({ state, limitations: [], truncated: false });
      const outcome = await runtime.wait(jobId, undefined);
      assert.equal(outcome.state, state);
      const view = owner.view(ctx, jobId);
      assert.equal(view?.getSnapshot()?.state, state);
      assert.equal(view?.getSnapshot()?.rows[0]?.kind, "tool");
      assert.deepEqual(view.getSnapshot()?.runningTools, []);
      const before = view.getSnapshot();
      assert.equal(before?.rows[0]?.kind === "tool" && before.rows[0].state, "interrupted");
      child.request.onActivity?.({ type: "tool_execution_start", toolCallId: "late", toolName: "late" });
      assert.deepEqual(view.getSnapshot(), before);
    }
    const expired = owner.view(ctx, ids[0] as string);
    let notified = false;
    const unsubscribe = expired?.subscribe(() => {
      notified = expired.getSnapshot() === undefined;
    });
    now += 86_400_001;
    assert.equal(runtime.inspectJobs().jobs.length, 0);
    assert.equal(notified, true);
    unsubscribe?.();
    assert.equal(owner.view(ctx, ids[0] as string), undefined);
    const rpc = createMockContext({ mode: "rpc" }).ctx;
    const rpcId = start("rpc", rpc);
    await Promise.resolve();
    assert.equal(pending.get("rpc")?.request.onActivity, undefined);
    assert.equal(owner.view(rpc, rpcId), undefined);
    const active = start("replaced");
    await Promise.resolve();
    const oldView = owner.view(ctx, active);
    assert.ok(oldView);
    const fresh = createMockContext({ mode: "tui" }).ctx;
    owner.start(fresh);
    assert.equal(clearCount, 1);
    assert.equal(oldView.getSnapshot(), undefined);
    pending
      .get("replaced")
      ?.request.onActivity?.({ type: "tool_execution_start", toolCallId: "late", toolName: "late" });
    assert.equal(runtime.getActivity(active), undefined);
  } finally {
    owner.stop();
    await runtime.shutdown();
    await broker.shutdown();
  }
});
