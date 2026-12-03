import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Api, InMemoryCredentialStore, InMemoryModelsStore, type Model } from "@earendil-works/pi-ai";
import {
  type AfterProviderResponseEvent,
  type AgentSession,
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionFactory,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { vi } from "vitest";

export type ProviderAdapterId = "openai" | "google";

export interface ObservedProviderEvents {
  requestCount: number;
  responses: Array<{ status: number; headers: Record<string, string> }>;
  settled: number;
}

export interface ProviderRetryRunOptions {
  provider: ProviderAdapterId;
  responses: readonly Response[];
  maxRetries: number;
  extensionFactories: ExtensionFactory[];
  prompt?: string;
}

export interface ProviderRetryRunResult {
  directory: string;
  model: Model<Api>;
  fetchCalls: number;
  observed: ObservedProviderEvents;
}

export function jsonErrorResponse(
  status: number,
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      ...headers,
    },
  });
}

export function openAIResponsesTextStreamResponse(
  text: string,
  options: {
    responseId?: string;
    model?: string;
    headers?: Record<string, string>;
  } = {},
): Response {
  const responseId = options.responseId ?? "resp_retry_ok";
  const model = options.model ?? "gpt-4o-mini";
  const item = {
    id: "msg_1",
    type: "message",
    role: "assistant",
    status: "completed",
    content: [{ type: "output_text", text, annotations: [] }],
  };
  return sseResponse(
    [
      { type: "response.created", response: { id: responseId, model, status: "in_progress" } },
      {
        type: "response.output_item.added",
        output_index: 0,
        item: { id: "msg_1", type: "message", role: "assistant", status: "in_progress", content: [] },
      },
      { type: "response.output_text.delta", output_index: 0, content_index: 0, delta: text },
      { type: "response.output_item.done", output_index: 0, item },
      {
        type: "response.completed",
        response: {
          id: responseId,
          model,
          status: "completed",
          output: [item],
          usage: {
            input_tokens: 10,
            output_tokens: 4,
            total_tokens: 14,
            input_tokens_details: { cached_tokens: 0 },
            output_tokens_details: { reasoning_tokens: 0 },
          },
        },
      },
    ],
    options.headers,
  );
}

export function openAIResponsesFailedStreamResponse(message: string, headers: Record<string, string> = {}): Response {
  return sseResponse(
    [
      { type: "response.created", response: { id: "resp_stream_failed", status: "in_progress" } },
      {
        type: "response.failed",
        response: {
          id: "resp_stream_failed",
          status: "failed",
          error: { code: "server_error", message },
        },
      },
    ],
    headers,
  );
}

export function googleTextStreamResponse(
  text: string,
  options: {
    responseId?: string;
    headers?: Record<string, string>;
  } = {},
): Response {
  return sseResponse(
    [
      {
        responseId: options.responseId ?? "gemini_retry_ok",
        candidates: [
          {
            content: { role: "model", parts: [{ text }] },
            finishReason: "STOP",
          },
        ],
        usageMetadata: {
          promptTokenCount: 10,
          candidatesTokenCount: 4,
          totalTokenCount: 14,
        },
      },
    ],
    options.headers,
  );
}

function sseResponse(events: readonly unknown[], headers: Record<string, string> = {}): Response {
  const payload = `${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}`;
  return new Response(payload, {
    status: 200,
    headers: {
      "content-type": "text/event-stream",
      ...headers,
    },
  });
}

export async function runProviderRetryScenario(options: ProviderRetryRunOptions): Promise<ProviderRetryRunResult> {
  const directory = await mkdtemp(join(tmpdir(), "pi-provider-retry-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = directory;
  const queued = [...options.responses];
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
    const next = queued.shift();
    if (!next) throw new Error("Unexpected extra provider HTTP request");
    return next;
  });

  const observed: ObservedProviderEvents = {
    requestCount: 0,
    responses: [],
    settled: 0,
  };
  let settleDone!: () => void;
  const settledPromise = new Promise<void>((resolve) => {
    settleDone = resolve;
  });

  const observer: ExtensionFactory = (pi) => {
    pi.on("before_provider_request", () => {
      observed.requestCount += 1;
    });
    pi.on("after_provider_response", (event: AfterProviderResponseEvent) => {
      observed.responses.push({ status: event.status, headers: { ...event.headers } });
    });
    pi.on("agent_settled", () => {
      observed.settled += 1;
      settleDone();
    });
  };

  let session: AgentSession | undefined;
  let settingsManager: SettingsManager | undefined;
  try {
    const credentials = new InMemoryCredentialStore();
    await credentials.modify(options.provider, async () => ({
      type: "api_key",
      key: "test-provider-key",
    }));
    const runtime = await ModelRuntime.create({
      credentials,
      modelsStore: new InMemoryModelsStore(),
      modelsPath: null,
      refreshOnCreate: false,
      allowModelNetwork: false,
    });
    const provider = runtime.getProvider(options.provider);
    assert.ok(provider, `expected builtin provider ${options.provider}`);
    const model = selectModel(provider.getModels(), options.provider);
    assert.ok(model, `expected text model for provider ${options.provider}`);

    settingsManager = SettingsManager.inMemory({
      enableAnalytics: false,
      cacheWarming: "off",
      compaction: { enabled: false },
      retry: {
        enabled: false,
        provider: {
          maxRetries: options.maxRetries,
          maxRetryDelayMs: 5_000,
        },
      },
    });
    const resourceLoader = new DefaultResourceLoader({
      cwd: directory,
      agentDir: directory,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
      agentsFilesOverride: () => ({ agentsFiles: [] }),
      extensionFactories: [observer, ...options.extensionFactories],
    });
    await resourceLoader.reload();
    assert.deepEqual(resourceLoader.getExtensions().errors, []);

    ({ session } = await createAgentSession({
      cwd: directory,
      agentDir: directory,
      modelRuntime: runtime,
      model,
      resourceLoader,
      settingsManager,
      sessionManager: SessionManager.inMemory(directory),
      noTools: "all",
      thinkingLevel: "off",
    }));
    await session.bindExtensions({ mode: "print" });

    await session.prompt(options.prompt ?? "hello");
    await settledPromise;
    assert.equal(queued.length, 0, "all mocked provider HTTP responses should be consumed");

    return {
      directory,
      model,
      fetchCalls: fetchSpy.mock.calls.length,
      observed,
    };
  } finally {
    try {
      if (session) {
        try {
          await session.abort();
        } finally {
          await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
          session.dispose();
        }
      }
      await settingsManager?.flush();
    } finally {
      fetchSpy.mockRestore();
      if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
      await rm(directory, { recursive: true, force: true });
    }
  }
}

function selectModel(models: readonly Model<Api>[], provider: ProviderAdapterId): Model<Api> | undefined {
  const expectedApi = provider === "openai" ? "openai-responses" : "google-generative-ai";
  return models.find((model) => model.api === expectedApi);
}
