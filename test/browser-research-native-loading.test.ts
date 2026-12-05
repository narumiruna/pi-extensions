import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  type Api,
  type AssistantMessage,
  getCurrentSystemPrompt,
  getCurrentTools,
  getInitialSystemMessage,
  getSystemMessageText,
  InMemoryCredentialStore,
  type Model,
  normalizeContext,
  resolveTranscript,
  resolveTranscriptTools,
  type Tool,
  type TranscriptContext,
  toToolDeclaration,
} from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionAPI,
  type ExtensionContext,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import {
  CHROME_DEVTOOLS_LOAD_TOOL_NAME,
  chromeDevtoolsToolExposureMode,
  configureChromeDevtoolsToolExposure,
  supportsNativeDeferredToolLoading as supportsChromeNativeLoading,
} from "../packages/pi-chrome-devtools/src/lazy-tools.js";
import {
  configureFirecrawlToolExposure,
  FIRECRAWL_LOAD_TOOL_NAME,
  firecrawlToolExposureMode,
  supportsNativeDeferredToolLoading as supportsFirecrawlNativeLoading,
} from "../packages/pi-firecrawl/src/lazy-tools.js";
import { createMockPi } from "./support.js";

// These serializers have no root export; a variable also avoids Pi's static subpath import issue.
const responsesSpecifier = "@earendil-works/pi-ai/api/openai-responses-shared";
const { convertResponsesMessages, convertResponsesTools, getResponsesToolSupport } = await import(responsesSpecifier);

const extensions = [
  {
    name: "Chrome DevTools",
    supports: supportsChromeNativeLoading,
    exposureMode: chromeDevtoolsToolExposureMode,
    loader: CHROME_DEVTOOLS_LOAD_TOOL_NAME,
    capability: "chrome_devtools_list_pages",
    package: "pi-chrome-devtools",
    otherCapability: "chrome_devtools_screenshot",
    query: "list open tabs",
    configure(pi: ExtensionAPI, model: ExtensionContext["model"]) {
      configureChromeDevtoolsToolExposure(pi, ["chrome_devtools_list_pages"], model, "lazy");
    },
  },
  {
    name: "Firecrawl",
    supports: supportsFirecrawlNativeLoading,
    exposureMode: firecrawlToolExposureMode,
    loader: FIRECRAWL_LOAD_TOOL_NAME,
    capability: "firecrawl_search",
    package: "pi-firecrawl",
    otherCapability: "firecrawl_scrape",
    query: "web search results",
    configure(pi: ExtensionAPI, model: ExtensionContext["model"]) {
      configureFirecrawlToolExposure(pi, ["firecrawl_search"], [], undefined, model, "lazy");
    },
  },
];
const responsesApis = ["openai-responses", "openai-codex-responses", "azure-openai-responses"] as const;
const flagValues = [undefined, false, true];
const apiFlags = [
  ["anthropic-messages", "supportsMidConvoToolChanges"],
  ["openai-completions", "supportsMidConvoToolAdditions"],
  ...responsesApis.flatMap((api) => [
    [api, "supportsAdditionalTools"],
    [api, "supportsToolSearch"],
  ]),
];
const compatibilityCases: { label: string; model: unknown; supported: boolean }[] = [
  { label: "missing model", model: undefined, supported: false },
  { label: "null model", model: null, supported: false },
  { label: "missing API and compat", model: {}, supported: false },
  {
    label: "legacy Anthropic model-name heuristic",
    model: { api: "anthropic-messages", provider: "anthropic", id: "claude-sonnet-4-5" },
    supported: false,
  },
];

function addCase(api: string, compat: unknown, supported: boolean, label = JSON.stringify(compat)) {
  compatibilityCases.push({ label: `${api}: ${label}`, model: { api, compat }, supported });
}

for (const [api, flag] of apiFlags) {
  for (const system of flagValues) {
    for (const tools of flagValues) {
      addCase(api, { supportsMidConvoSystemMessages: system, [flag]: tools }, system === true && tools === true);
    }
  }
  // Malformed values must not become opt-ins through JavaScript truthiness.
  for (const value of [null, 0, 1, "false", "true", [], {}]) {
    addCase(api, { supportsMidConvoSystemMessages: value, [flag]: true }, false);
    addCase(api, { supportsMidConvoSystemMessages: true, [flag]: value }, false);
  }
  const valid = { supportsMidConvoSystemMessages: true, [flag]: true };
  for (const [index, compat] of [
    undefined,
    null,
    true,
    1,
    "true",
    Object.assign([], valid),
    Object.assign(() => undefined, valid),
  ].entries()) {
    addCase(api, compat, false, `malformed compat container ${index}`);
  }
}

for (const api of responsesApis) {
  for (const system of flagValues) {
    for (const additional of flagValues) {
      for (const search of flagValues) {
        addCase(
          api,
          {
            supportsMidConvoSystemMessages: system,
            supportsAdditionalTools: additional,
            supportsToolSearch: search,
          },
          system === true && (additional === true || search === true),
        );
      }
    }
  }
  addCase(
    api,
    { supportsMidConvoSystemMessages: true, supportsAdditionalTools: "true", supportsToolSearch: true },
    true,
  );
  addCase(
    api,
    { supportsMidConvoSystemMessages: true, supportsAdditionalTools: true, supportsToolSearch: "true" },
    true,
  );
}

const allFlags = {
  supportsMidConvoSystemMessages: true,
  supportsMidConvoToolChanges: true,
  supportsMidConvoToolAdditions: true,
  supportsAdditionalTools: true,
  supportsToolSearch: true,
};
for (const api of [
  "google-generative-ai",
  "google-vertex",
  "bedrock-converse-stream",
  "mistral-conversations",
  "custom",
  "",
]) {
  addCase(api, allFlags, false, "unsupported API with every current flag enabled");
}
for (const [api, legacy] of [
  ["anthropic-messages", { supportsToolReferences: true }],
  ["openai-completions", { deferredToolsMode: "kimi" }],
  ["openai-completions", { supportsToolSearch: true }],
  ["anthropic-messages", { supportsMidConvoToolAdditions: true }],
  ["openai-completions", { supportsMidConvoToolChanges: true }],
  ...responsesApis.map(
    (api) => [api, { supportsMidConvoToolChanges: true, supportsMidConvoToolAdditions: true }] as const,
  ),
] as const) {
  addCase(
    api,
    { supportsMidConvoSystemMessages: true, ...legacy },
    false,
    `legacy or wrong API flags ${JSON.stringify(legacy)}`,
  );
}

for (const extension of extensions) {
  test.each(compatibilityCases)(`${extension.name} native loading: $label`, ({ model, supported }) => {
    const candidate = model as ExtensionContext["model"];
    assert.equal(extension.supports(candidate), supported);
    const mock = createMockPi({ activeTools: ["read"] });
    extension.configure(mock.pi, candidate);
    assert.equal(extension.exposureMode(mock.pi), supported ? "native deferred" : "eager");
    assert.deepEqual(mock.rawPi.getActiveTools(), [
      "read",
      extension.loader,
      ...(supported ? [] : [extension.capability]),
    ]);
  });
}

type AnthropicBlock = {
  type: string;
  text?: string;
  cache_control?: unknown;
  tool?: { type: string; definition: { name: string; input_schema: unknown } };
};

type AnthropicMessage = { role: string; content: string | AnthropicBlock[] };

type AnthropicRequest = {
  model: string;
  system: unknown;
  tools: Array<{ name: string; defer_loading?: boolean }>;
  messages: AnthropicMessage[];
};

function anthropicResponse(model: string, load?: { name: string; query: string }) {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const events = [
    {
      type: "message_start",
      message: { id: "msg_fixture", type: "message", role: "assistant", model, content: [], usage },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: load
        ? { type: "tool_use", id: "toolu_fixture", name: load.name, input: {} }
        : { type: "text", text: "Done." },
    },
    ...(load
      ? [
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "input_json_delta", partial_json: JSON.stringify({ query: load.query, limit: 1 }) },
          },
        ]
      : []),
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: load ? "tool_use" : "end_turn" }, usage },
    { type: "message_stop" },
  ];
  return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
}

function assertMessagePrefix(current: AnthropicRequest, previous: AnthropicRequest) {
  const withoutMovingBreakpoint = (messages: AnthropicMessage[]) =>
    messages.map(({ content, ...message }) => ({
      ...message,
      content:
        typeof content === "string"
          ? [{ type: "text", text: content }]
          : content.map(({ cache_control: _breakpoint, ...block }) => block),
    }));
  assert.deepEqual(
    withoutMovingBreakpoint(current.messages.slice(0, previous.messages.length)),
    withoutMovingBreakpoint(previous.messages),
  );
}

for (const extension of extensions) {
  for (const { modelId, native } of [
    { modelId: "claude-opus-5.5", native: true },
    { modelId: "claude-sonnet-5", native: false },
  ]) {
    test(`${extension.name} Copilot ${modelId} uses ${native ? "native tool additions" : "eager exposure"}`, async () => {
      const directory = await mkdtemp(join(tmpdir(), "pi-copilot-native-loading-"));
      let session: Awaited<ReturnType<typeof createAgentSession>>["session"] | undefined;
      try {
        vi.stubEnv("PI_CODING_AGENT_DIR", directory);
        const configured = [extension.capability, extension.otherCapability];
        await writeFile(
          join(directory, `${extension.package}.json`),
          JSON.stringify({ toolMode: "lazy", tools: configured, browser: { autoLaunch: false }, updatedAt: 1 }),
        );
        const credentials = new InMemoryCredentialStore();
        await credentials.modify("github-copilot", async () => ({ type: "api_key", key: "fixture" }));
        const modelRuntime = await ModelRuntime.create({
          credentials,
          modelsPath: null,
          modelsStorePath: join(directory, "models-cache.json"),
          refreshOnCreate: false,
        });
        const model = modelRuntime.getModel("github-copilot", modelId);
        assert.ok(model);
        assert.equal(model.api, "anthropic-messages");
        assert.equal(extension.supports(model), native);

        const requests: AnthropicRequest[] = [];
        vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          assert.match(new URL(request.url).pathname, /\/messages$/);
          assert.equal(request.method, "POST");
          assert.ok(requests.length < (native ? 3 : 1), "Unexpected request");
          const payload = (await request.json()) as AnthropicRequest;
          assert.equal(payload.model, modelId);
          requests.push(payload);
          return anthropicResponse(
            modelId,
            native && requests.length === 1 ? { name: extension.loader, query: extension.query } : undefined,
          );
        });
        const settingsManager = SettingsManager.inMemory({
          cacheWarming: "off",
          retry: { enabled: false, provider: { maxRetries: 0 } },
          compaction: { enabled: false },
        });
        const resourceLoader = new DefaultResourceLoader({
          cwd: directory,
          agentDir: directory,
          settingsManager,
          noExtensions: true,
          noSkills: true,
          noContextFiles: true,
          noPromptTemplates: true,
          noThemes: true,
          additionalExtensionPaths: [resolve("packages", extension.package)],
        });
        await resourceLoader.reload();
        assert.deepEqual(resourceLoader.getExtensions().errors, []);
        ({ session } = await createAgentSession({
          cwd: directory,
          agentDir: directory,
          modelRuntime,
          model,
          thinkingLevel: "off",
          settingsManager,
          resourceLoader,
          sessionManager: SessionManager.inMemory(directory),
        }));
        const errors: unknown[] = [];
        await session.bindExtensions({ mode: "print", onError: (error) => errors.push(error) });
        await session.prompt("Prepare the requested capability.");
        assert.equal(session.getLastAssistantText(), "Done.");
        assert.deepEqual(errors, []);
        const [before, loaded] = requests;
        assert.ok(before);
        assert.ok(before.system);
        const toolPrefix = extension.loader.slice(0, -"load".length);
        const extensionNames = before.tools.map(({ name }) => name).filter((name) => name.startsWith(toolPrefix));
        assert.deepEqual(extensionNames.sort(), [extension.loader, ...(native ? [] : configured)].sort());
        if (!native) {
          assert.equal(requests.length, 1);
          assert.ok(before.messages.every(({ role }) => role !== "system"));
          assert.ok(before.tools.every(({ defer_loading }) => defer_loading !== true));
          return;
        }

        assert.equal(requests.length, 2);
        assert.ok(loaded);
        assert.ok(before.tools.some(({ defer_loading }) => defer_loading === true));
        assert.deepEqual(loaded.system, before.system);
        assert.deepEqual(loaded.tools, before.tools);
        assertMessagePrefix(loaded, before);
        const toolResultIndex = loaded.messages.findIndex(
          ({ content }) => Array.isArray(content) && content.some(({ type }) => type === "tool_result"),
        );
        const updates = loaded.messages.filter(({ role, content }) => role === "system" && content.length > 0);
        assert.equal(updates.length, 1);
        const update = updates[0];
        assert.ok(update && Array.isArray(update.content));
        assert.equal(update.content.length, 1);
        const [addition] = update.content;
        assert.equal(addition?.type, "tool_addition");
        assert.equal(addition.tool?.type, "tool_definition");
        assert.equal(addition.tool?.definition.name, extension.capability);
        assert.ok(addition.tool?.definition.input_schema);
        assert.ok(toolResultIndex >= 0 && toolResultIndex < loaded.messages.indexOf(update));
        const result = session.messages.find(
          (message) => message.role === "toolResult" && message.toolName === extension.loader,
        );
        assert.ok(result?.role === "toolResult" && !result.isError);

        await session.prompt("Continue with an ordinary turn.");
        assert.equal(requests.length, 3);
        const next = requests[2];
        assert.ok(next);
        assert.deepEqual(next.system, before.system);
        assert.deepEqual(next.tools, before.tools);
        assertMessagePrefix(next, loaded);
        assert.equal(session.getLastAssistantText(), "Done.");
        assert.deepEqual(errors, []);
      } finally {
        try {
          await session?.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
        } finally {
          session?.dispose();
          vi.unstubAllGlobals();
          vi.unstubAllEnvs();
          await rm(directory, { recursive: true, force: true });
        }
      }
    });
  }
}

function syntheticTool(name: string): Tool {
  return {
    name,
    description: `Synthetic ${name} definition.`,
    parameters: {
      type: "object",
      properties: { query: { type: "string" } },
      required: ["query"],
      additionalProperties: false,
    },
    constrainedSampling: { type: "json_schema", strict: "prefer" },
  };
}

function syntheticModel(api: Api, compat: Record<string, boolean>): Model<Api> {
  return {
    api,
    provider: "synthetic-browser-research",
    id: "synthetic-model",
    name: "Synthetic model",
    baseUrl: "https://example.invalid",
    reasoning: false,
    input: ["text"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 32_000,
    maxTokens: 1_000,
    compat,
  };
}

function assistant(model: Model<Api>, content: AssistantMessage["content"]): AssistantMessage {
  return {
    role: "assistant",
    api: model.api,
    provider: model.provider,
    model: model.id,
    content,
    stopReason: content.some((block) => block.type === "toolCall") ? "toolUse" : "stop",
    timestamp: 0,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
  };
}

function cacheInput(model: Model<Api>, context: TranscriptContext) {
  const compat = model.compat as Record<string, boolean>;
  const resolved = resolveTranscript(context, compat.supportsMidConvoSystemMessages);
  const tools = getCurrentTools(resolved.messages);
  const requestTools = resolveTranscriptTools(resolved.messages, getResponsesToolSupport(compat)).requestTools;
  const codex = model.api === "openai-codex-responses";
  const toolOptions = { supportsStrictMode: true, ...(codex ? { strict: null } : {}) };
  const initial = getInitialSystemMessage(resolved.messages);
  // Only model-visible content: no transport settings, usage, timestamps, or runtime tool fields.
  return JSON.parse(
    JSON.stringify({
      systemPrompt: getCurrentSystemPrompt(resolved.messages),
      instructions: codex && initial ? getSystemMessageText(initial) : undefined,
      names: tools.map((tool) => tool.name),
      definitions: tools.map(toToolDeclaration),
      requestTools: convertResponsesTools(requestTools, toolOptions),
      messages: convertResponsesMessages(model, resolved, new Set([model.provider]), {
        ...compat,
        includeSystemPrompt: !codex,
        toolOptions,
      }),
    }),
  );
}

for (const extension of extensions) {
  for (const api of responsesApis) {
    for (const flag of ["supportsAdditionalTools", "supportsToolSearch"]) {
      test(`${extension.name} ${api} ${flag} anchors additions and retains ordinary request prefixes`, () => {
        const model = syntheticModel(api, { supportsMidConvoSystemMessages: true, [flag]: true });
        assert.equal(extension.supports(model), true);
        const loader = syntheticTool(extension.loader);
        const capability = syntheticTool(extension.capability);
        const context = normalizeContext({
          systemPrompt: "Use browser research tools only when requested.",
          tools: [loader],
          messages: [{ role: "user", content: "Load a research capability.", timestamp: 0 }],
        });
        const before = cacheInput(model, context);
        context.messages.push(
          assistant(model, [
            { type: "toolCall", id: "load_call|fc_load", name: loader.name, arguments: { query: "research" } },
          ]),
          {
            role: "toolResult",
            toolCallId: "load_call|fc_load",
            toolName: loader.name,
            content: [{ type: "text", text: "Research capability loaded." }],
            isError: false,
            timestamp: 0,
          },
          { role: "system", content: "", toolsAdded: [capability], timestamp: 0 },
        );
        const loaded = cacheInput(model, context);
        assert.equal(loaded.systemPrompt, before.systemPrompt);
        assert.equal(loaded.instructions, before.instructions);
        assert.deepEqual(loaded.names, [loader.name, capability.name]);
        assert.deepEqual(loaded.definitions, JSON.parse(JSON.stringify([loader, capability])));
        assert.deepEqual(loaded.requestTools, before.requestTools);
        assert.deepEqual(loaded.messages.slice(0, before.messages.length), before.messages);

        const additional = flag === "supportsAdditionalTools";
        const payloadType = additional ? "additional_tools" : "tool_search_output";
        const declarations = loaded.messages.filter((item: { type?: string }) => item.type === payloadType);
        assert.deepEqual(
          declarations.map((item: { tools: unknown }) => item.tools),
          [
            ...(additional ? [convertResponsesTools([loader], { strict: null, supportsStrictMode: true })] : []),
            convertResponsesTools([capability], {
              supportsStrictMode: true,
              ...(api === "openai-codex-responses" ? { strict: null } : {}),
              ...(!additional ? { toolSearchResult: true } : {}),
            }),
          ],
        );
        assert.ok(
          loaded.messages.findIndex((item: { type?: string }) => item.type === "function_call_output") <
            loaded.messages.findLastIndex((item: { type?: string }) => item.type === payloadType),
        );
        assert.deepEqual(
          before.requestTools,
          additional ? [] : convertResponsesTools([loader], { supportsStrictMode: true }),
        );

        let previous = loaded;
        for (const turn of ["First ordinary turn.", "Second ordinary turn."]) {
          context.messages.push(assistant(model, [{ type: "text", text: "Synthetic research response." }]), {
            role: "user",
            content: turn,
            timestamp: 0,
          });
          const current = cacheInput(model, context);
          assert.deepEqual({ ...current, messages: previous.messages }, previous);
          assert.deepEqual(current.messages.slice(0, previous.messages.length), previous.messages);
          previous = current;
        }
      });
    }
  }
}
