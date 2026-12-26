import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  type Api,
  createAssistantMessageEventStream,
  fauxAssistantMessage,
  InMemoryCredentialStore,
  type Model,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
  convertToLlm,
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionContext,
  ModelRuntime,
  type SessionBeforeCompactEvent,
  type SessionCompactEvent,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { onTestFinished, test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { createCheckpointDetails, fallbackSummary, latestCheckpoint } from "../src/checkpoint.js";
import { PLAINTEXT_CHECKPOINT_TYPE, savedPlaintextCheckpoint } from "../src/checkpoint-portability.js";
import { projectedKeptMessages } from "../src/checkpoint-projection.js";
import { createCodexCompactExtension } from "../src/codex-compact.js";
import { CODEX_COMPACT_SETTINGS_FILE, createCodexCompactSettingsRuntime } from "../src/settings.js";

const issuer: Model<Api> = {
  id: "issuer-model",
  name: "Fixture issuer",
  api: "openai-responses",
  provider: "fixture-issuer",
  baseUrl: "https://issuer.invalid/v1",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 100_000,
  maxTokens: 10_000,
};
const recovered = "Issuer-only fact: VIOLET-5831.\nKeep  spacing.";
const native = "Visible work summarized.";
const turn = "Interrupted request summarized.";
const tail = `Recent tail ${"keep ".repeat(200)}`;
const checkpointArtifacts =
  /opaque-fixture|fixture-issuer-key|PI_CODEX_REMOTE_CHECKPOINT|stores the older history opaquely/;
const successCases = [
  ["work first", ["recover", "work", "work", "manual", "native", "commit"]],
  ["direct manual", ["manual", "recover", "native", "commit"]],
  ["warm cache", ["manual", "native", "commit"]],
  ["threshold before work", ["threshold", "recover", "native", "commit", "work"]],
  ["threshold after work", ["recover", "work", "threshold", "native", "commit"]],
  ["overflow", ["recover", "work", "overflow", "native", "turn prefix", "commit", "work"]],
] as const;
type Scenario = (typeof successCases)[number][0] | "veto" | "native failure" | "accept" | "refuse";

function response(text: string) {
  const item = { type: "message", id: "msg", role: "assistant", content: [{ type: "output_text", text }] };
  const events = [
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id: "resp", status: "completed", output: [item] } },
  ];
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function provider(model: Model<Api>) {
  return {
    id: model.provider,
    name: model.name,
    getModels: () => [model],
    auth: { apiKey: { name: "Fixture", resolve: async () => ({ auth: { apiKey: `${model.provider}-key` } }) } },
  };
}

function assistant(model: Model<Api>, text: string, input = 10) {
  // Pi ignores usage at or before the latest compaction boundary.
  vi.setSystemTime(Date.now() + 1);
  const message = fauxAssistantMessage(text);
  return {
    ...message,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: { ...message.usage, input, output: 1, totalTokens: input + 1 },
  };
}

async function handoff(scenario: Scenario) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Unexpected non-fixture fetch"));
  const directory = await mkdtemp(join(tmpdir(), "pi-native-handoff-"));
  onTestFinished(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, CODEX_COMPACT_SETTINGS_FILE);
  await writeFile(path, JSON.stringify({ protocol: "remote-v2", checkpointRecovery: "summarize", maxRetries: 0 }));
  const outage = scenario === "accept" || scenario === "refuse";
  const trace: string[] = [];
  const requests: string[] = [];
  const work: TranscriptContext["messages"][] = [];
  const summaries: string[] = [];
  const fixtureFetch: typeof fetch = async (_url, init) => {
    const body = String(init?.body);
    const recovery = body.includes("Summarize the preceding conversation");
    requests.push(body);
    trace.push(recovery ? "recover" : "replay");
    if (outage && requests.length === 1) return Response.json({ error: { message: "Unavailable" } }, { status: 503 });
    return response(recovery ? recovered : "Replayed checkpoint");
  };
  const modelRuntime = await ModelRuntime.create({
    credentials: new InMemoryCredentialStore(),
    modelsPath: null,
    refreshOnCreate: false,
  });
  onTestFinished(() => modelRuntime.dispose());
  const responses = modelRuntime.getProvider("openai");
  assert.ok(responses);
  modelRuntime.registerNativeProvider({
    ...provider(issuer),
    stream: responses.stream,
    streamSimple: (model, context, options) =>
      responses.streamSimple(model, context, { ...options, fetch: fixtureFetch, maxRetries: 0 }),
  });
  const target = {
    ...issuer,
    id: "native-model",
    name: "Fixture target",
    provider: "fixture-target",
    baseUrl: "https://target.invalid/v1",
    api: scenario === "direct manual" ? "openai-completions" : "anthropic-messages",
  };
  modelRuntime.registerNativeProvider({
    ...provider(target),
    stream() {
      throw new Error("Expected Pi's streamSimple");
    },
    streamSimple(model, context, options) {
      assert.equal(options?.apiKey, "fixture-target-key");
      const input = JSON.stringify(context.messages);
      const kind = input.includes("# Conversation")
        ? "turn prefix"
        : input.includes("<conversation>")
          ? "native"
          : "work";
      const compacting = kind !== "work";
      trace.push(kind);
      if (compacting) summaries.push(input);
      else work.push(structuredClone(context.messages));
      const firstWork = !compacting && work.length === 1;
      const high = firstWork && (scenario === "threshold after work" || outage);
      const overflow = firstWork && scenario === "overflow";
      const answer = { "turn prefix": turn, native, work: "Work done" }[kind];
      const message = assistant(model, answer, high ? 90_000 : 10);
      const stream = createAssistantMessageEventStream();
      if (overflow || (scenario === "native failure" && compacting)) {
        if (overflow) message.usage = { ...message.usage, input: 100_500, output: 0, totalTokens: 100_500 };
        message.stopReason = "error";
        message.content = [];
        message.errorMessage = compacting ? "Native failure" : "prompt is too long: 100500 tokens > 100000 maximum";
        stream.push({ type: "error", reason: "error", error: message });
      } else stream.push({ type: "done", reason: "stop", message });
      return stream;
    },
  });
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: true, reserveTokens: 15_000, keepRecentTokens: 150 },
    retry: { enabled: false },
  });
  const preparations: SessionBeforeCompactEvent[] = [];
  const commits: SessionCompactEvent[] = [];
  const isolated = { cwd: directory, agentDir: directory, settingsManager };
  const resourceLoader = new DefaultResourceLoader({
    ...isolated,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    agentsFilesOverride: () => ({ agentsFiles: [] }),
    extensionFactories: [
      createCodexCompactExtension({ fetch: fixtureFetch, settingsRuntime: createCodexCompactSettingsRuntime(path) }),
      (pi) => {
        pi.on("ui_prompt_start", (event) => {
          trace.push(event.kind);
        });
        pi.on("session_before_compact", (event) => {
          preparations.push(event);
          if (scenario === "veto") {
            trace.push("veto");
            return { cancel: true };
          }
        });
        pi.on("session_compact", (event) => {
          trace.push("commit");
          commits.push(event);
        });
      },
    ],
  });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const manager = SessionManager.inMemory(directory);
  manager.appendMessage({ role: "user", content: "Original fact: VIOLET-5831", timestamp: 0 });
  const snapshot = { role: "user" as const, content: "Snapshot", timestamp: 1 };
  const snapshotId = manager.appendMessage(snapshot);
  const details = createCheckpointDetails({
    provider: issuer.provider,
    api: issuer.api,
    modelId: issuer.id,
    profile: "openai-responses-v1",
    protocol: "remote-v2",
    replacementHistory: [{ type: "compaction", encrypted_content: "opaque-fixture" }],
    keptMessages: [snapshot],
  });
  const entryId = manager.appendCompaction(fallbackSummary(details.checkpointId), snapshotId, 1000, details, true);
  manager.appendMessage({ role: "user", content: "Visible work", timestamp: Date.now() });
  manager.appendMessage({ role: "user", content: tail, timestamp: Date.now() });
  if (scenario === "threshold before work") manager.appendMessage(assistant(issuer, "Prior response", 90_000));
  if (scenario === "warm cache")
    manager.appendCustomEntry(PLAINTEXT_CHECKPOINT_TYPE, {
      entryId,
      checkpointId: details.checkpointId,
      summary: recovered,
    });
  const { session } = await createAgentSession({
    ...isolated,
    modelRuntime,
    model: issuer,
    resourceLoader,
    sessionManager: manager,
    noTools: "all",
  });
  onTestFinished(() => session.dispose());
  session.subscribe((event) => {
    if (event.type === "compaction_start") trace.push(event.reason);
  });
  const select = vi.fn(async (_title: string, choices: string[]) => choices[scenario === "accept" ? 1 : 0]);
  const { ctx }: { ctx: ExtensionContext } = createMockContext({ select });
  await session.bindExtensions({
    mode: "tui",
    uiContext: ctx.ui,
    onError: ({ error }) => {
      trace.push(`Extension error: ${error}`);
    },
  });
  await session.setModel(target);
  assert.deepEqual(trace, []);
  const active = () => latestCheckpoint(manager.getBranch())?.entry.id;
  assert.equal(active(), entryId);
  return {
    session,
    manager,
    active,
    entryId,
    snapshotId,
    trace,
    requests,
    work,
    summaries,
    preparations,
    commits,
    select,
  };
}

for (const [scenario, expected] of successCases) {
  test(`real Pi native handoff: ${scenario}`, async () => {
    const { session, manager, active, entryId, trace, requests, work, summaries, preparations, commits } =
      await handoff(scenario);
    if (scenario === "work first") {
      await session.prompt("Continue");
      await session.prompt("Keep going");
      assert.deepEqual(trace, ["recover", "work", "work"]);
      const checkpoint = latestCheckpoint(manager.getBranch());
      assert.ok(checkpoint && checkpoint.entry.id === entryId);
      assert.equal(savedPlaintextCheckpoint(manager.getBranch(), checkpoint), recovered);
      assert.deepEqual(work[1].slice(0, work[0].length), work[0]);
    }
    const manual = scenario === "direct manual" || scenario === "warm cache" || scenario === "work first";
    if (manual) await session.compact("Focus on tests");
    else await session.prompt("Continue");
    assert.deepEqual(trace, expected);
    assert.equal(active(), undefined);
    if (scenario !== "warm cache") {
      assert.match(requests[0], /opaque-fixture/);
      assert.doesNotMatch(requests[0], /Visible work|Recent tail|Focus on tests/);
    }
    assert.match(summaries[0], /Visible work/);
    if (manual) assert.match(summaries[0], /Focus on tests/);
    assert.doesNotMatch(summaries.join(""), checkpointArtifacts);
    assert.doesNotMatch(summaries.join(""), /VIOLET/);
    const { preparation, branchEntries } = preparations[0];
    assert.match(preparation.previousSummary ?? "", /stores the older history opaquely/);
    const { compactionEntry: saved, fromExtension, willRetry } = commits[0];
    assert.equal(fromExtension, true);
    assert.equal(willRetry, scenario === "overflow");
    const suffix = preparation.isSplitTurn ? `\n\n---\n\n**Turn Context (split turn):**\n\n${turn}` : "";
    assert.equal(saved.summary, `${recovered}\n\n${native}${suffix}`);
    assert.equal(saved.firstKeptEntryId, preparation.firstKeptEntryId);
    assert.equal(saved.tokensBefore, preparation.tokensBefore);
    assert.equal(saved.usage?.totalTokens, 11 * summaries.length);
    const kept = convertToLlm(
      projectedKeptMessages(branchEntries, branchEntries.at(-1)?.id ?? null, saved.firstKeptEntryId),
    );
    assert.equal(manager.getBranch().filter((entry) => entry.type === "compaction").length, 2);
    if (willRetry) assert.match(JSON.stringify(work[1]), /Interrupted request summarized/);
    if (scenario === "direct manual") await session.reload();
    await session.prompt(`Follow up ${"more ".repeat(200)}`);
    assert.deepEqual(trace, [...expected, "work"]);
    for (const messages of work) {
      const input = JSON.stringify(messages);
      assert.equal(input.match(/VIOLET-5831/g)?.length, 1);
      if (input.includes(native)) {
        for (const message of kept) {
          assert.equal(messages.filter((item) => isDeepStrictEqual(item, message)).length, 1);
        }
      } else assert.equal(input.match(/Recent tail/g)?.length, 1);
      assert.doesNotMatch(input, checkpointArtifacts);
    }
    assert.match(JSON.stringify(work.at(-1)), /Visible work summarized/);
    if (scenario === "direct manual") {
      assert.equal((await session.compact()).summary, native);
      assert.match(summaries[1], /VIOLET-5831/);
      assert.equal(commits[1].fromExtension, false);
      assert.deepEqual(trace, [...expected, "work", "manual", "native", "commit"]);
    }
  });
}

for (const scenario of ["veto", "native failure"] as const) {
  test(`real Pi ${scenario} preserves issuer replay`, async () => {
    const { session, active, entryId, requests, trace } = await handoff(scenario);
    await assert.rejects(session.compact(), /Compaction cancelled/);
    assert.equal(active(), entryId);
    await session.setModel(issuer);
    await session.prompt("Resume on issuer");
    assert.deepEqual(trace, ["manual", "recover", "native", ...(scenario === "veto" ? ["veto"] : []), "replay"]);
    assert.match(requests[1], /opaque-fixture/);
  });
}

for (const choice of ["accept", "refuse"] as const) {
  test(`real Pi 503 during work: ${choice} visible-only threshold compaction`, async () => {
    const { session, manager, active, entryId, snapshotId, trace, work, commits, select } = await handoff(choice);
    await session.prompt("Continue");
    const expected = ["recover", "work", "threshold", "select"];
    if (choice === "accept") expected.push("native", "commit");
    assert.deepEqual(trace, expected);
    assert.match(JSON.stringify(work[0]), /stores the older history opaquely/);
    const [title, choices] = select.mock.calls[0];
    assert.match(title, /older history will not return automatically/i);
    assert.match(choices[0], /keep|preserve|cancel/i);
    assert.match(choices[1], /compact visible messages only/i);
    if (choice === "refuse") {
      assert.equal(active(), entryId);
      return;
    }
    assert.equal(commits[0].fromExtension, false);
    assert.equal(commits[0].compactionEntry.summary, native);
    assert.equal(active(), undefined);
    await session.reload();
    await session.prompt("Follow up when issuer is available");
    assert.deepEqual(trace, [...expected, "work"]);
    assert.match(JSON.stringify(work[1]), /Visible work summarized/);
    assert.doesNotMatch(JSON.stringify(work[1]), /VIOLET|opaque-fixture/);
    const abandoned = structuredClone(manager.getBranch());
    const leaf = manager.getLeafId();
    assert.ok(leaf);
    const navigation = await session.navigateTree(snapshotId, { summarize: false });
    assert.equal(navigation.cancelled, false);
    await session.prompt("Recover from the original transcript");
    assert.match(JSON.stringify(work[2]), /Original fact: VIOLET-5831/);
    assert.deepEqual(manager.getBranch(leaf), abandoned);
    assert.deepEqual(trace, [...expected, "work", "work"]);
  });
}
