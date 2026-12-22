import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Api, InMemoryCredentialStore, type Model, type Provider } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionFactory,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { onTestFinished, test, vi } from "vitest";

const model: Model<Api> = {
  id: "goal-compaction-fixture",
  name: "Goal compaction fixture",
  api: "openai-responses",
  provider: "openai",
  baseUrl: "https://example.test/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 272_000,
  maxTokens: 10_000,
};

async function goalSession(
  goalFirst: boolean,
  fixtureFetch: typeof fetch,
  background?: { budget: number; observer: ExtensionFactory },
) {
  const directory = await mkdtemp(join(tmpdir(), "pi-goal-compaction-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = directory;
  let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
  onTestFinished(async () => {
    if (session) await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    session?.dispose();
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    await rm(directory, { recursive: true, force: true });
  });
  vi.resetModules();
  const { default: goal } = await import("../packages/pi-goal/src/index.js");
  const { createCodexCompactExtension } = await import("../packages/pi-codex-compact/src/codex-compact.js");
  const { DEFAULT_CODEX_COMPACT_SETTINGS } = await import("../packages/pi-codex-compact/src/settings.js");
  const specifier = "@earendil-works/pi-ai/providers/openai";
  const { openaiProvider } = (await import(specifier)) as { openaiProvider(): Provider };
  const credentials = new InMemoryCredentialStore();
  await credentials.modify("openai", async () => ({ type: "api_key", key: "fixture" }));
  const runtime = await ModelRuntime.create({
    credentials,
    modelsPath: null,
    modelsStorePath: join(directory, "models.json"),
    refreshOnCreate: false,
  });
  const native = openaiProvider();
  runtime.registerNativeProvider({
    ...native,
    streamSimple: (model, context, options) => {
      if (!background) throw new Error("Unexpected ordinary inference during manual compaction");
      return native.streamSimple(model, context, { ...options, transport: "sse", maxRetries: 0, fetch: fixtureFetch });
    },
  });
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: true, reserveTokens: 16384, keepRecentTokens: 100 },
    retry: { enabled: false },
  });
  const state = {
    kind: "loaded" as const,
    path: join(directory, "pi-codex-compact.json"),
    document: {},
    settings: {
      ...DEFAULT_CODEX_COMPACT_SETTINGS,
      protocol: background ? "remote-v2" : "responses-compact",
      asyncCompaction: !!background,
      maxRetries: 0,
    },
  } as const;
  const compact = createCodexCompactExtension({
    settingsRuntime: {
      get: () => state,
      reload: async () => state,
      update: async () => state,
      flush: async () => {},
    },
    fetch: fixtureFetch,
  });
  const extensionFactories: ExtensionFactory[] = goalFirst ? [goal, compact] : [compact, goal];
  if (background) extensionFactories.push(background.observer);
  const resourceLoader = new DefaultResourceLoader({
    cwd: directory,
    agentDir: directory,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    agentsFilesOverride: () => ({ agentsFiles: [] }),
    extensionFactories,
  });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const manager = SessionManager.inMemory(directory);
  manager.appendMessage({ role: "user", content: "Earlier context ".repeat(1500), timestamp: 1 });
  manager.appendMessage({ role: "user", content: "Recent input ".repeat(100), timestamp: 2 });
  manager.appendCustomEntry("goal-state", {
    goal: {
      id: "fixture-goal",
      text: "Synthetic objective",
      status: "active",
      startedAt: 1,
      updatedAt: 1,
      iteration: 0,
      tokensUsed: 0,
      tokenBudget: background?.budget,
      timeUsedSeconds: 0,
      baselineTokens: 0,
    },
  });
  ({ session } = await createAgentSession({
    cwd: directory,
    agentDir: directory,
    modelRuntime: runtime,
    model,
    resourceLoader,
    settingsManager,
    sessionManager: manager,
  }));
  await session.bindExtensions({ mode: "print" });
  return { session, manager };
}

// Reach the 65% background threshold, then Pi's threshold, then spend the remaining Goal budget.
const turnTokens = [176_800, 256_000, 10];
const backgroundTokens = 12;

function response(turn: number | "compact") {
  const total = turn === "compact" ? backgroundTokens : turnTokens[turn - 1];
  assert.ok(total, "Unexpected extra model request");
  const item =
    turn === "compact"
      ? { type: "compaction", id: "cmp_goal", encrypted_content: "fixture-opaque" }
      : {
          type: "message",
          id: `msg_${turn}`,
          role: "assistant",
          status: "completed",
          content: [{ type: "output_text", text: `Answer ${turn}`, annotations: [] }],
        };
  const events = [
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        id: `resp_${turn}`,
        status: "completed",
        output: [item],
        usage: { input_tokens: total - 2, output_tokens: 2, total_tokens: total },
      },
    },
  ];
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

for (const goalFirst of [true, false]) {
  const order = goalFirst ? "Goal first" : "Codex first";
  test(`real Pi manual compaction preserves active Goal bookkeeping (${order})`, async () => {
    const manualFetch = vi.fn<typeof fetch>(async (input) => {
      assert.match(String(input), /\/responses\/compact$/);
      return Response.json({
        output: [{ type: "compaction", encrypted_content: "fixture-opaque" }],
        usage: { input_tokens: 10, output_tokens: 2, total_tokens: 12 },
      });
    });
    const { session, manager } = await goalSession(goalFirst, manualFetch);
    const before = manager.getBranch();
    const countStates = () =>
      manager.getBranch().filter((entry) => entry.type === "custom" && entry.customType === "goal-state").length;
    const beforeStates = countStates();
    await session.compact();
    assert.equal(manualFetch.mock.calls.length, 1);
    assert.equal(manager.getBranch().filter((entry) => entry.type === "compaction").length, 1);
    assert.ok(countStates() > beforeStates, "Goal still persists its usage snapshot");
    assert.deepEqual(manager.getBranch().slice(0, before.length), before, "Raw history is preserved");
  });

  for (const veto of [false, true]) {
    test(`real Pi Goal ${veto ? "vetoes" : "accepts"} prepared compaction at threshold (${order})`, async () => {
      const budget = turnTokens[0] + turnTokens[1] + (veto ? 0 : turnTokens[2]);
      const trace: string[] = [];
      const prepared = Promise.withResolvers<void>();
      let turns = 0;
      let replay = "";
      const fixtureFetch: typeof fetch = async (_input, init) => {
        const { input } = JSON.parse(String(init?.body));
        if (input.at(-1)?.type === "compaction_trigger") {
          trace.push("trigger");
          return response("compact");
        }
        trace.push(`turn ${++turns}`);
        if (turns === 3) replay = JSON.stringify(input);
        return response(turns);
      };
      const { session, manager } = await goalSession(goalFirst, fixtureFetch, {
        budget,
        observer(pi) {
          pi.on("turn_end", async (event) => {
            if (event.outcome !== "completed" || turns > 2) return;
            // Queue work only after Pi records the background response. The second follow-up
            // makes Pi check the threshold before agent_end, while Goal can still veto it.
            if (turns === 1) await prepared.promise;
            pi.sendMessage(
              { customType: "fixture-follow-up", content: `Queued work ${turns}`, display: false },
              { deliverAs: "followUp" },
            );
          });
          pi.on("session_compact", (event) => {
            trace.push(`committed ${event.reason}`);
          });
          pi.on("session_compact_failed", (event) => {
            trace.push(`${event.aborted ? "cancelled" : "failed"} ${event.reason}`);
          });
        },
      });
      session.subscribe((event) => {
        if (event.type === "entry_appended" && event.entry.type === "usage") {
          trace.push("usage");
          prepared.resolve();
        }
      });
      await session.prompt("Start the synthetic task.");
      const { loadGoalStateFromSession } = await import("../packages/pi-goal/src/persistence.js");
      const { goal } = loadGoalStateFromSession({ sessionManager: manager });
      assert.deepEqual(trace, [
        "turn 1",
        "trigger",
        "usage",
        "turn 2",
        ...(veto ? ["cancelled threshold"] : ["committed threshold", "turn 3"]),
      ]);
      assert.equal(goal?.status, "budget_limited");
      assert.equal(goal?.tokensUsed, budget);
      const branch = manager.getBranch();
      const compactions = branch.filter((entry) => entry.type === "compaction");
      assert.equal(compactions.length, veto ? 0 : 1);
      if (!veto) {
        assert.equal(compactions[0].usage, undefined);
        assert.deepEqual(replay.match(/fixture-opaque|Queued work \d|Answer \d/g), [
          "fixture-opaque",
          "Queued work 1",
          "Answer 2",
          "Queued work 2",
        ]);
      }
      // Pi bills the background request, but Goal only budgets assistant turns.
      assert.deepEqual(
        branch.filter((entry) => entry.type === "usage").map((entry) => entry.usage.totalTokens),
        [backgroundTokens],
      );
      assert.equal(session.getSessionStats().tokens.total, budget + backgroundTokens);
    });
  }
}
