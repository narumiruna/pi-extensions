import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  type AssistantMessage,
  InMemoryCredentialStore,
  type Model,
  normalizeContext,
  type SimpleStreamOptions,
  type StreamFunction,
  type SystemMessage,
  toToolDeclaration,
  type UserMessage,
} from "@earendil-works/pi-ai";
import {
  convertToLlm,
  createAgentSession,
  createGrepToolDefinition,
  createReadToolDefinition,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  VERSION,
} from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { formatImplementationHandoff } from "../src/fresh-implementation.js";
import { createModeContractMessage, modeContractContent } from "../src/mode-contract.js";
import type { PlanModeState } from "../src/state.js";

const BASE_PROMPT = "Keep the existing implementation scope.";
const BASE_SECTION = "Review the configuration and tests.";
const MID_PROMPT = "Preserve the compatibility promise.";
const MID_SECTION = "Do not change the public setting names.";
const PLAN = "# Approved implementation\n\n1. Update the parser.\n2. Run the parser tests.";
const NEXT_RESPONSE = "The parser change is ready for verification.";
const NEXT_PROMPT = "Verify the parser now.";
const toolNames = ["read", "grep"];
const modelDefaults = {
  baseUrl: "https://provider-payload.test",
  reasoning: false,
  input: ["text" as const],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 100_000,
  maxTokens: 1_000,
};
const anthropic: Model<"anthropic-messages"> = {
  ...modelDefaults,
  id: "mid-system-fixture",
  name: "Mid-system Anthropic fixture",
  api: "anthropic-messages",
  provider: "anthropic",
  compat: { supportsMidConvoSystemMessages: true },
};
const gemini: Model<"google-generative-ai"> = {
  ...modelDefaults,
  id: "gemini-3-flash-preview",
  name: "Gemini fixture",
  api: "google-generative-ai",
  provider: "google",
};

function user(content: string): UserMessage {
  return { role: "user", content, timestamp: Date.now() };
}

function assistant(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: anthropic.api,
    provider: anthropic.provider,
    model: anthropic.id,
    usage: { ...modelDefaults.cost, totalTokens: 0, cost: { ...modelDefaults.cost, total: 0 } },
    stopReason: "stop",
    timestamp: Date.now(),
  };
}

function compactedBranch(cwd: string) {
  const manager = SessionManager.inMemory(cwd);
  manager.appendMessage({
    role: "system",
    content: BASE_PROMPT,
    sections: { constraints: BASE_SECTION },
    toolsAdded: [createReadToolDefinition(cwd), createGrepToolDefinition(cwd)].map(toToolDeclaration),
    timestamp: Date.now(),
  });
  manager.appendMessage(user("I approve the parser plan."));
  const normal = createModeContractMessage("normal");
  manager.appendCustomMessageEntry(normal.customType, normal.content, normal.display, normal.details);
  manager.appendMessage(user(formatImplementationHandoff(PLAN)));
  manager.appendCustomEntry("plan-mode-state", {
    enabled: false,
    awaitingAction: false,
    activeImplementation: {
      id: "approved-parser",
      plan: PLAN,
      source: "plan_mode_complete",
      startedAt: 1,
      retention: "keep",
    },
  } satisfies PlanModeState);
  const firstKept = manager.appendMessage(user("Start with the parser configuration."));
  manager.appendMessage(assistant("I reviewed the parser configuration."));
  manager.appendCompaction("The user approved the parser implementation.", firstKept, 3_000);
  manager.appendMessage(user("Keep compatibility with existing settings."));
  const midSystem: SystemMessage = {
    role: "system",
    content: MID_PROMPT,
    sections: { constraints: MID_SECTION },
    timestamp: Date.now(),
  };
  manager.appendMessage(midSystem);
  manager.appendMessage(assistant("The existing setting names can stay unchanged."));
  manager.appendMessage(user("Continue implementation after compaction."));
  return { manager, midSystem };
}

type CacheApi = "anthropic-messages" | "google-generative-ai";
type TextPart = { text: string };
interface ProviderMessage {
  role: string;
  content?: string | TextPart[];
  parts?: TextPart[];
}
interface ProviderTool {
  name: string;
  description: string;
  input_schema?: unknown;
  parametersJsonSchema?: unknown;
}

async function capturePayload<TApi extends CacheApi>(model: Model<TApi>, messages: AgentMessage[]) {
  const specifier = `@earendil-works/pi-ai/api/${model.api}`;
  const { streamSimple }: { streamSimple: StreamFunction<TApi, SimpleStreamOptions> } = await import(specifier);
  const captured = "Stopped after local provider payload capture";
  let payload: unknown;
  const result = await streamSimple(model, normalizeContext({ messages: convertToLlm(messages) }), {
    apiKey: "offline-fixture",
    cacheRetention: "none",
    env: {},
    fetch: async () => {
      throw new Error("Provider payload capture must not use the network");
    },
    onPayload(value) {
      payload = structuredClone(value);
      throw new Error(captured);
    },
  }).result();
  assert.equal(result.stopReason, "error");
  assert.ok(result.errorMessage?.includes(captured), result.errorMessage);
  assert.ok(payload);
  if (model.api === "anthropic-messages") {
    const { system, tools, messages, tool_choice } = payload as {
      system: Array<{ type: string; text: string }>;
      tools: ProviderTool[];
      messages: ProviderMessage[];
      tool_choice?: unknown;
    };
    return { instructions: system, tools, messages, toolChoice: tool_choice };
  }
  const { contents, config } = payload as {
    contents: ProviderMessage[];
    config: {
      systemInstruction: string;
      tools: Array<{ functionDeclarations: ProviderTool[] }>;
      toolConfig?: unknown;
    };
  };
  return {
    instructions: config.systemInstruction,
    tools: config.tools.flatMap((tool) => tool.functionDeclarations),
    messages: contents,
    toolChoice: config.toolConfig,
  };
}

function assertExactPrefix(actual: readonly unknown[], prefix: readonly unknown[]) {
  assert.deepEqual(
    actual.slice(0, prefix.length).map((value) => JSON.stringify(value)),
    prefix.map((value) => JSON.stringify(value)),
  );
}

function providerText(message: ProviderMessage) {
  if (typeof message.content === "string") return message.content;
  return (message.content ?? message.parts ?? []).map(({ text }) => text).join("\n");
}

test("real Pi restores Normal mode and the approved plan at a stable post-compaction request boundary", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-plan-mode-cache-restoration-"));
  const agentDir = join(root, "agent");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
  try {
    await mkdir(agentDir);
    process.env.PI_CODING_AGENT_DIR = agentDir;
    const { manager, midSystem } = compactedBranch(root);
    const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false } });
    const resourceLoader = new DefaultResourceLoader({
      cwd: root,
      agentDir,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noContextFiles: true,
      additionalExtensionPaths: [resolve("packages/pi-plan-mode/src/index.ts")],
    });
    await resourceLoader.reload();
    assert.deepEqual(resourceLoader.getExtensions().errors, []);
    const modelRuntime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      refreshOnCreate: false,
    });
    ({ session } = await createAgentSession({
      cwd: root,
      agentDir,
      settingsManager,
      resourceLoader,
      modelRuntime,
      model: anthropic,
      sessionManager: manager,
      tools: toolNames,
      sessionStartEvent: { type: "session_start", reason: "resume" },
    }));
    const errors: unknown[] = [];
    await session.bindExtensions({ mode: "json", onError: (error) => errors.push(error) });
    const runner = session.extensionRunner;
    const raw = manager.buildSessionContext().messages;
    assert.deepEqual(
      raw.map(({ role }) => role),
      ["system", "compactionSummary", "user", "assistant", "user", "system", "assistant", "user"],
    );
    assert.deepEqual(raw[5], midSystem);
    const first = await runner.emitContext(raw);
    assert.deepEqual(first[5], midSystem, "the runner must preserve the mid-conversation system update in place");
    assert.deepEqual(first.slice(0, raw.length), raw, "no restoration may modify the retained transcript");
    assert.ok(
      runner.hasHandlers("context_with_system"),
      `Plan Mode must use the full transcript hook on Pi ${VERSION}`,
    );
    const restored = first.slice(raw.length);
    assert.deepEqual(
      restored.map((message) => message.role === "custom" && message.customType),
      ["plan-mode-transition", "plan-mode-implementation-context"],
    );
    const restoredText = restored.map((message) => {
      assert.equal(message.role, "custom");
      assert.ok(typeof message.content === "string");
      return message.content;
    });
    assert.equal(restoredText[0], modeContractContent("normal"));
    assert.match(restoredText[1] ?? "", /^\[ACTIVE IMPLEMENTATION PLAN\]/u);
    assert.ok(restoredText[1]?.endsWith(`\n\n${PLAN}`));

    manager.appendMessage(assistant(NEXT_RESPONSE));
    manager.appendMessage(user(NEXT_PROMPT));
    const rawExpanded = manager.buildSessionContext().messages;
    assert.deepEqual(rawExpanded.slice(0, raw.length), raw);
    assert.equal(rawExpanded.length, raw.length + 2, "the second request starts from the raw branch projection");
    const second = await runner.emitContext(rawExpanded);
    assert.deepEqual(second.slice(0, raw.length), raw);
    assert.deepEqual(second.slice(first.length), rawExpanded.slice(raw.length));

    for (const model of [anthropic, gemini]) {
      const baseline = await capturePayload(model, raw);
      const restoredRequest = await capturePayload(model, first);
      const continuedRequest = await capturePayload(model, second);
      assert.deepEqual(
        baseline.tools.map(({ name }) => name),
        toolNames,
      );
      assert.ok(baseline.tools.every((tool) => tool.description && (tool.input_schema || tool.parametersJsonSchema)));
      for (const request of [restoredRequest, continuedRequest]) {
        assert.deepEqual(request.instructions, baseline.instructions);
        assert.deepEqual(request.tools, baseline.tools);
        assert.deepEqual(request.toolChoice, baseline.toolChoice);
      }
      assertExactPrefix(restoredRequest.messages, baseline.messages);
      assertExactPrefix(continuedRequest.messages, restoredRequest.messages);
      assert.deepEqual(restoredRequest.messages.slice(baseline.messages.length).map(providerText), restoredText);
      assert.deepEqual(continuedRequest.messages.slice(restoredRequest.messages.length).map(providerText), [
        NEXT_RESPONSE,
        NEXT_PROMPT,
      ]);
      if (model.api === "anthropic-messages") {
        assert.deepEqual(restoredRequest.instructions, [{ type: "text", text: `${BASE_PROMPT}\n\n${BASE_SECTION}` }]);
        assert.deepEqual(restoredRequest.messages[4], {
          role: "system",
          content: [
            { type: "text", text: `${MID_PROMPT}\n\nUpdated system prompt section "constraints":\n\n${MID_SECTION}` },
          ],
        });
      } else {
        assert.equal(restoredRequest.instructions, [BASE_PROMPT, MID_PROMPT, MID_SECTION].join("\n\n"));
        assert.ok(restoredRequest.messages.every(({ role }) => role !== "system"));
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    try {
      await session?.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
    } finally {
      session?.dispose();
      if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
      await rm(root, { recursive: true, force: true });
    }
  }
});
