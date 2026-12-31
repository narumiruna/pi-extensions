import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { isKittyProtocolActive, setKittyProtocolActive } from "@earendil-works/pi-tui";
import { test } from "vitest";
import { createContextBoundary } from "../src/context-boundary.js";
import {
  createInteractionContractMessage,
  INTERACTION_CONTRACT_MESSAGE_TYPE,
  interactionContractFromMessage,
} from "../src/interaction-contract.js";
import {
  createInteractionCoordinator,
  createInteractionInputGuard,
  interactionShortcutAvailable,
} from "../src/interaction-coordinator.js";
import { createModeContractMessage } from "../src/mode-contract.js";
import { type PlanModeState, restorePlanModeState } from "../src/state.js";
import { createMockContext, createMockPi } from "./support.js";

function fixture(initial: PlanModeState = { enabled: true, awaitingAction: false, interactionMode: "discussion" }) {
  let state = initial;
  let writes = 0;
  let aborts = 0;
  let failWrites = 0;
  const mock = createMockPi();
  const context = createMockContext({
    mode: "tui",
    hasUI: true,
    abort: () => {
      aborts += 1;
    },
  });
  const coordinator = createInteractionCoordinator(mock.pi, {
    getState: () => state,
    setState: (next) => {
      state = next;
    },
    persistState: () => {
      writes += 1;
      if (failWrites-- > 0) throw new Error("disk failed");
    },
    captureCurrent: () => () => true,
    clearReadyIntent() {},
    resetFinalization() {},
    updateUi() {},
  });
  return {
    coordinator,
    mock,
    context,
    state: () => state,
    writes: () => writes,
    aborts: () => aborts,
    failWrites: (count: number) => {
      failWrites = count;
    },
  };
}

for (const kitty of [false, true]) {
  test(`configured Alt+S respects actual native key matches (Kitty=${kitty})`, () => {
    const previous = isKittyProtocolActive();
    setKittyProtocolActive(kitty);
    try {
      for (const [keys, available] of [
        [[], true],
        ["alt+s", false],
        ["ALT+S", false],
        [["f2", "Alt+S"], false],
        ["alt+0", false],
        ["alt+9", false],
        ["shift+alt+s", true],
        ["alt+shift+s", true],
        ["ctrl+alt+s", true],
        ["alt+ctrl+s", true],
        ["alt+p", true],
        ["alt+enter", true],
        ["alt+return", true],
        ["esc", true],
        ["s", true],
        ["ctrl+s", true],
        ["f2", true],
        ["nonsense", true],
        ["alt+alt+s", true],
        [null, true],
        [7, true],
      ] as const) {
        assert.equal(interactionShortcutAvailable({ "tui.select.cancel": keys }, "alt+s"), available, String(keys));
      }
      assert.equal(
        interactionShortcutAvailable({}, "alt+s", "alt+s"),
        false,
        "the existing Plan toggle takes priority",
      );
      assert.equal(interactionShortcutAvailable({}, "alt+s", "ctrl+alt+p"), true);
    } finally {
      setKittyProtocolActive(previous);
    }
  });
}

test.each(["f4", "f10", "f11", "f12", "ctrl+c"] as const)("interaction cannot register over %s", (key) => {
  assert.equal(interactionShortcutAvailable({}, key), false);
});

test("the default remains separate from legacy Ctrl+S and yields to native aliases", () => {
  assert.equal(interactionShortcutAvailable({ native: ["Ctrl+S", "ctrl+]", "ctrl+-"] }), true);
  assert.equal(interactionShortcutAvailable({ native: ["f2", "CTRL+Shift+S"] }), false);
  assert.equal(interactionShortcutAvailable({}, undefined, "ctrl+shift+s"), false);
});

test("raw input guard ignores releases, repeats, complete and fragmented pastes", () => {
  const guard = createInteractionInputGuard();
  assert.equal(guard("\u001bOQ"), true);
  assert.equal(guard("\u001b[12;1:2~"), false);
  assert.equal(guard("\u001b[12;1:3~"), false);
  assert.equal(guard("\u001b[200~hello\u001bOQ\u001b[201~"), false);
  assert.equal(guard("\u001b[20"), false);
  assert.equal(guard("0~draft"), false);
  assert.equal(guard("\u001bOQ"), false);
  assert.equal(guard("\u001b[201"), false);
  assert.equal(guard("~"), false);
  assert.equal(guard("\u001bOQ"), true);
});

test("Plan guards isolate sessions and prioritize Escape only outside a paste in adjustment", () => {
  const session = createInteractionInputGuard();
  const adjustment = createInteractionInputGuard(true);
  assert.equal(session("\x1b"), false);
  assert.equal(adjustment("\x1b"), true);
  for (const guard of [session, adjustment]) {
    for (const data of ["\x1b[2", "00~", "\x1b[201~\x1b[200~", "\x1b", "\x03", "\x1b[20", "1~"]) {
      assert.equal(guard(data), false);
    }
    assert.equal(guard("\x1bOS"), true);
  }
  assert.equal(session("\x1b[200~"), false);
  assert.equal(createInteractionInputGuard()("\x1bOS"), true);
  assert.equal(adjustment("\x1b"), true);
});

test("restoration appends once and preserves every prior serialized message", () => {
  const f = fixture();
  const prefix = [
    createModeContractMessage("plan", 0),
    { role: "compactionSummary", summary: "Earlier planning" },
    { role: "user", content: "Continue" },
  ];
  const serialized = JSON.stringify(prefix);
  const first = f.coordinator.transformContext(prefix, f.context.ctx);
  assert.equal(JSON.stringify(first.slice(0, prefix.length)), serialized);
  assert.equal(first.length, prefix.length + 1);
  assert.equal(f.mock.sentMessages.length, 1);
  assert.equal((first.at(-1) as { customType: string }).customType, INTERACTION_CONTRACT_MESSAGE_TYPE);
  assert.deepEqual(f.mock.sentMessages[0]?.options, { triggerTurn: false });
  assert.deepEqual(f.coordinator.transformContext(structuredClone(prefix), f.context.ctx), first);
  assert.deepEqual(f.coordinator.transformContext(structuredClone(first), f.context.ctx), first);
  assert.equal(f.mock.sentMessages.length, 1);
});

test("deferred fallback publication stays at its first request boundary after newer output", () => {
  const f = fixture();
  const prefix = [createModeContractMessage("plan", 0), { role: "user", content: "Discuss" }];
  const first = f.coordinator.transformContext(prefix, f.context.ctx);
  const assistant = { role: "assistant", content: [{ type: "text", text: "Discussion" }] };
  const persisted = { ...(f.mock.sentMessages[0]?.message as object), role: "custom", timestamp: 125 };
  const physical = [...prefix, assistant, persisted];
  const next = f.coordinator.transformContext(physical, f.context.ctx);
  assert.deepEqual(next.slice(0, first.length), first);
  assert.deepEqual(next.at(-1), assistant);
  assert.equal(f.mock.sentMessages.length, 1);
  assert.deepEqual(f.coordinator.transformContext(structuredClone(physical), f.context.ctx), next);
  const reloaded = fixture();
  assert.deepEqual(reloaded.coordinator.transformContext(physical, reloaded.context.ctx), next);
  assert.equal(reloaded.mock.sentMessages.length, 0, "persisted metadata restores the boundary after reload");
});

test("immediate fallback publication is stable and ignores unrelated metadata", () => {
  const f = fixture();
  const prefix = [createModeContractMessage("plan", 0), { role: "user", content: "Discuss" }];
  const first = f.coordinator.transformContext(prefix, f.context.ctx);
  const persisted = { ...(f.mock.sentMessages[0]?.message as object), role: "custom", timestamp: 900 };
  assert.deepEqual(f.coordinator.transformContext([...prefix, persisted], f.context.ctx), first);
  assert.equal(f.mock.sentMessages.length, 1);
});

test("a changed compaction boundary gets one new fallback rather than a stale anchor", () => {
  const f = fixture();
  f.coordinator.transformContext([{ role: "user", content: "Before compaction" }], f.context.ctx);
  const compacted = [{ role: "compactionSummary", summary: "New summary" }];
  const next = f.coordinator.transformContext(compacted, f.context.ctx);
  assert.deepEqual(next.slice(0, 1), compacted);
  assert.equal(f.mock.sentMessages.length, 2);
  assert.deepEqual(f.coordinator.transformContext(compacted, f.context.ctx), next);
  assert.equal(f.mock.sentMessages.length, 2);
});

for (const published of [true, false]) {
  test(`restored contract prefixes survive toggle, exit, reload, and a new workflow (published=${published})`, () => {
    const f = fixture();
    if (!published) f.mock.rawPi.sendMessage = () => {};
    const prefix = [createModeContractMessage("plan", 0), { role: "user", content: "Before restoration" }];
    const first = f.coordinator.transformContext(prefix, f.context.ctx);
    const assistant = { role: "assistant", content: [{ type: "text", text: "First discussion" }] };
    const physical = [...prefix, assistant, ...(published ? [{ ...(first.at(-1) as object), timestamp: 100 }] : [])];
    const second = f.coordinator.transformContext(physical, f.context.ctx);
    assert.deepEqual(second.slice(0, first.length), first);
    assert.equal(f.coordinator.toggle(f.context.ctx), true);
    const afterToggle = [
      ...physical,
      ...(published ? [createInteractionContractMessage("questions", 200)] : []),
      { role: "user", content: "Next question turn" },
    ];
    const third = f.coordinator.transformContext(afterToggle, f.context.ctx);
    assert.deepEqual(third.slice(0, second.length), second);

    f.state().enabled = false;
    f.state().interactionMode = undefined;
    const restoredState = restorePlanModeState([{ type: "custom", customType: "state", data: f.state() }], "state");
    const reloaded = fixture(restoredState);
    const afterExit = [
      ...afterToggle,
      { role: "assistant", content: "Next answer" },
      createModeContractMessage("normal", 300),
    ];
    const fourth = reloaded.coordinator.transformContext(afterExit, reloaded.context.ctx);
    assert.deepEqual(fourth.slice(0, third.length), third);
    assert.equal(reloaded.mock.sentMessages.length, 0, "inactive restoration never starts publication or a turn");

    reloaded.state().enabled = true;
    reloaded.state().interactionMode = "questions";
    reloaded.coordinator.reset();
    const nextWorkflow = [
      ...afterExit,
      createModeContractMessage("plan", 400),
      createInteractionContractMessage("questions", 401),
      { role: "user", content: "A different plan" },
    ];
    const fifth = reloaded.coordinator.transformContext(nextWorkflow, reloaded.context.ctx);
    assert.deepEqual(fifth.slice(0, fourth.length), fourth);
    assert.equal(reloaded.mock.sentMessages.length, 0);
  });
}

test.each([false, true])("v1 questions replay before the new route, including a late copy: %s", (late) => {
  const prefix = [{ role: "compactionSummary", summary: "Earlier decisions" }];
  const boundary = createContextBoundary(prefix);
  const details = { version: 1 as const, mode: "questions" as const, contextBoundary: boundary };
  const old = {
    role: "custom",
    customType: INTERACTION_CONTRACT_MESSAGE_TYPE,
    display: false,
    timestamp: 0,
    content: readFileSync(new URL("./fixtures/pre-routing-questions-contract.txt", import.meta.url), "utf8").replace(
      /\r\n/g,
      "\n",
    ),
    details,
  };
  assert.equal(interactionContractFromMessage(old), "legacy");
  assert.equal(interactionContractFromMessage({ ...old, content: `${old.content} ` }), undefined);
  const next = { role: "user", content: "Continue" };
  const source = [...prefix, next, ...(late ? [{ ...old, timestamp: 123 }] : [])];
  const f = fixture({
    enabled: true,
    awaitingAction: false,
    interactionMode: "questions",
    interactionRestorations: [{ version: 1, mode: "questions", boundary }],
  });
  const first = f.coordinator.transformContext(source, f.context.ctx);
  assert.deepEqual(first.slice(0, -1), [...prefix, old, next]);
  assert.equal(interactionContractFromMessage(first.at(-1)), "questions");
  assert.deepEqual(f.coordinator.transformContext(source, f.context.ctx), first);
  assert.equal(f.writes(), 1);
});

test("reload replays the old UI route then appends just one change without saving a preference", () => {
  const f = fixture({ enabled: true, awaitingAction: false, interactionMode: "questions" });
  const print = createMockContext({ mode: "print", hasUI: false });
  const raw = [{ role: "compactionSummary", summary: "Continue planning" }];
  const first = f.coordinator.transformContext(raw, print.ctx);
  assert.equal(interactionContractFromMessage(first.at(-1)), "text");
  const reloaded = fixture(restorePlanModeState([{ type: "custom", customType: "state", data: f.state() }], "state"));
  const followUp = { role: "user", content: "Next turn" };
  const after = reloaded.coordinator.transformContext([...raw, followUp], reloaded.context.ctx);
  assert.deepEqual(after.slice(0, -1), [...first, followUp]);
  assert.equal(interactionContractFromMessage(after.at(-1)), "questions");
  const delayed = [
    ...raw,
    followUp,
    ...[first.at(-1), after.at(-1)].map((m) => ({ ...(m as object), timestamp: 123 })),
  ];
  assert.deepEqual(reloaded.coordinator.transformContext(delayed, reloaded.context.ctx), after);
  const again = reloaded.coordinator.transformContext(delayed, print.ctx);
  assert.deepEqual(again.slice(0, -1), after);
  assert.equal(interactionContractFromMessage(again.at(-1)), "text");
  assert.equal(reloaded.state().interactionMode, "questions");
  assert.equal(reloaded.writes(), 2);
  assert.equal(reloaded.mock.sentUserMessages.length, 0);
});

test("inactive state does not inject an interaction contract", () => {
  const f = fixture({ enabled: false, awaitingAction: false });
  const messages = [{ role: "user", content: "Normal" }];
  assert.equal(f.coordinator.transformContext(messages, f.context.ctx), messages);
  assert.equal(f.mock.sentMessages.length, 0);
});

test("switch publication failure restores the previous state and contract without a turn", () => {
  const f = fixture();
  const sendMessage = f.mock.rawPi.sendMessage.bind(f.mock.rawPi);
  let attempts = 0;
  f.mock.rawPi.sendMessage = (message, options) => {
    if (++attempts === 1) throw new Error("publication failed");
    sendMessage(message, options);
  };
  assert.equal(f.coordinator.toggle(f.context.ctx), false);
  assert.equal(f.state().interactionMode, "discussion");
  assert.equal(f.writes(), 2);
  assert.match(JSON.stringify(f.mock.sentMessages.at(-1)), /DISCUSSION/);
  assert.equal(f.mock.sentUserMessages.length, 0);
  assert.equal(f.aborts(), 0);
});

test("failed rollback aborts and blocks questionnaires until the workflow is reset", () => {
  const f = fixture({ enabled: true, awaitingAction: false, interactionMode: "questions" });
  f.failWrites(2);
  assert.equal(f.coordinator.toggle(f.context.ctx), false);
  assert.equal(f.coordinator.questionsPaused(), true);
  assert.equal(f.aborts(), 1);
  assert.match(f.context.notifications.at(-1)?.message ?? "", /reload/);
  assert.equal(f.coordinator.toggle(f.context.ctx), false);
  f.coordinator.reset();
  assert.equal(f.coordinator.questionsPaused(), false);
  assert.equal(f.coordinator.toggle(f.context.ctx), true);
  assert.equal(f.state().interactionMode, "discussion");
});

test("lost asynchronous publication restores from durable state at the same boundary after reload", () => {
  const f = fixture();
  // Pi's void sendMessage returns before an asynchronous failure is reported.
  f.mock.rawPi.sendMessage = () => {};
  const prefix = [createModeContractMessage("plan", 0), { role: "user", content: "Discuss" }];
  const first = f.coordinator.transformContext(prefix, f.context.ctx);
  assert.equal(f.writes(), 1);
  const restored = restorePlanModeState(
    [{ type: "custom", customType: "plan-mode-state", data: f.state() }],
    "plan-mode-state",
  );
  const reloaded = fixture(restored);
  const assistant = { role: "assistant", content: [{ type: "text", text: "More discussion" }] };
  const second = reloaded.coordinator.transformContext([...prefix, assistant], reloaded.context.ctx);
  assert.deepEqual(second.slice(0, first.length), first);
  assert.deepEqual(second.at(-1), assistant);
  assert.equal(reloaded.writes(), 0);
  assert.equal(
    reloaded.mock.sentMessages.length,
    0,
    "ordinary turns do not retry a failed fire-and-forget publication",
  );
});

test("interaction history rejects malformed anchors and preserves valid records across mode boundaries", () => {
  const valid = { version: 1, mode: "discussion", boundary: { length: 3, hash: "a".repeat(64) } };
  for (const interactionFallback of [
    undefined,
    null,
    {},
    { ...valid, version: 2 },
    { ...valid, version: 2, mode: "questions" },
    { ...valid, version: 2, mode: "questions", route: "unsupported" },
    { ...valid, version: 1, route: "text" },
    { ...valid, mode: "invalid" },
    { ...valid, boundary: { length: -1, hash: "a".repeat(64) } },
    { ...valid, boundary: { length: 0, hash: "invalid" } },
  ]) {
    const restored = restorePlanModeState(
      [
        {
          type: "custom",
          customType: "state",
          data: { enabled: true, interactionMode: "discussion", interactionRestorations: [interactionFallback] },
        },
      ],
      "state",
    );
    assert.equal(restored.interactionRestorations, undefined);
  }
  const restored = restorePlanModeState(
    [
      {
        type: "custom",
        customType: "state",
        data: { enabled: false, interactionRestorations: [valid] },
      },
    ],
    "state",
  );
  assert.deepEqual(restored.interactionRestorations, [valid]);
  assert.equal(restored.interactionMode, undefined);
});

test("a retained explicit interaction needs no restoration or republishing", () => {
  const f = fixture();
  const messages = [
    createModeContractMessage("plan", 0),
    createInteractionContractMessage("discussion", 1),
    { role: "user", content: "More" },
  ];
  assert.equal(f.coordinator.transformContext(messages, f.context.ctx), messages);
  assert.equal(f.mock.sentMessages.length, 0);
});
