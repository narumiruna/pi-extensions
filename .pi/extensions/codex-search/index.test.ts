import { mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, fauxToolCall, InMemoryCredentialStore } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  type ExtensionAPI,
  type ExtensionCommandContext,
  type ExtensionUIContext,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { Check } from "typebox/value";
import { afterEach, expect, test, vi } from "vitest";
import { search } from "./client.js";
import { parameters } from "./commands.js";
import codexSearch from "./index.js";

const baseUrl = "https://chatgpt.com/backend-api";
const provider = "openai-codex";
const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture-account" } };
const token = `header.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.signature`;
const query = { search_query: [{ q: "Rust edition guide", domains: ["doc.rust-lang.org"], recency: 30 }] };

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test("Pi discovers the extension, authenticates and follows a reference in the same session", async ({
  onTestFinished,
}) => {
  const cwd = await mkdtemp(join(tmpdir(), "codex-search-test-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  const agentDir = join(cwd, "agent");
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  vi.stubEnv("PI_OFFLINE", "1");
  const extensions = join(cwd, ".pi", "extensions");
  await mkdir(extensions, { recursive: true });
  await symlink(import.meta.dirname, join(extensions, "codex-search"), "junction");
  const results = [{ type: "text_result", ref_id: "turn0search0", url: "https://doc.rust-lang.org/" }];
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ output: "[turn0search0] Rust", results, encrypted_output: "private" }))
    .mockResolvedValueOnce(Response.json({ output: "Edition guide" }));
  vi.stubGlobal("fetch", fetch);
  const credentials = new InMemoryCredentialStore();
  await credentials.modify(provider, async () => ({
    type: "oauth",
    access: token,
    refresh: "unused",
    expires: Date.now() + 3_600_000,
  }));
  const modelRuntime = await ModelRuntime.create({
    credentials,
    modelsPath: null,
    modelsStorePath: join(cwd, "models.json"),
  });
  const faux = fauxProvider({ tokensPerSecond: Infinity });
  modelRuntime.registerNativeProvider(faux.provider);
  const open = { open: [{ ref_id: "turn0search0", lineno: 12 }] };
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("codex_search", query)),
    fauxAssistantMessage(fauxToolCall("codex_search", open)),
    fauxAssistantMessage("done"),
  ]);
  const settingsManager = SettingsManager.inMemory({ cacheWarming: "off", retry: { enabled: false } });
  settingsManager.setProjectTrusted(true);
  const resourceLoader = new DefaultResourceLoader({
    cwd,
    agentDir,
    settingsManager,
    noSkills: true,
    noContextFiles: true,
    noPromptTemplates: true,
    noThemes: true,
  });
  await resourceLoader.reload();
  expect(resourceLoader.getExtensions().errors).toEqual([]);
  const sessionManager = SessionManager.inMemory(cwd);
  const { session } = await createAgentSession({
    cwd,
    agentDir,
    modelRuntime,
    model: faux.getModel(),
    settingsManager,
    resourceLoader,
    sessionManager,
  });
  try {
    const notify = vi.fn();
    const uiContext = { notify, setStatus: vi.fn() } as unknown as ExtensionUIContext;
    await session.bindExtensions({ mode: "tui", uiContext });
    await session.prompt("Private prompt. Look up the guide and open the first result.");
    const messages = session.agent.state.messages.filter((message) => message.role === "toolResult");
    expect(messages).toMatchObject([
      {
        isError: false,
        content: [{ type: "text", text: "[turn0search0] Rust\n[turn0search0] https://doc.rust-lang.org/" }],
        details: { results },
      },
      { isError: false, content: [{ type: "text", text: "Edition guide" }] },
    ]);
    expect(JSON.stringify(messages)).not.toContain("private");
    expect(fetch).toHaveBeenCalledTimes(2);
    for (const [i, [url, init]] of fetch.mock.calls.entries()) {
      expect(url).toBe("https://chatgpt.com/backend-api/codex/alpha/search");
      expect(init).toMatchObject({ method: "POST", redirect: "error" });
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe(`Bearer ${token}`);
      expect(headers.get("chatgpt-account-id")).toBe("fixture-account");
      expect(JSON.parse(String(init?.body))).toEqual({
        id: sessionManager.getSessionId(),
        model: "gpt-6.2-sol",
        commands: [query, open][i],
        settings: { allowed_callers: ["direct"], external_web_access: true },
        max_output_tokens: 10_000,
      });
    }
    const messageCount = session.agent.state.messages.length;
    fetch.mockResolvedValueOnce(Response.json({ output: "Short answer" }));
    await session.prompt("/codex-search direct query");
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(notify).toHaveBeenCalledWith("Short answer", "info");
    expect(session.agent.state.messages).toHaveLength(messageCount);
  } finally {
    session.dispose();
  }
});

function setup() {
  const fetch = vi.fn<typeof globalThis.fetch>();
  vi.stubGlobal("fetch", fetch);
  const model = { provider, baseUrl, id: "gpt-6.3-astra" };
  const registry = {
    getAll: () => [model],
    getProvider: () => ({ id: provider, baseUrl, auth: { oauth: {} } }),
    isUsingOAuth: () => true,
    getProviderAuth: vi.fn(async () => ({ auth: { apiKey: token, baseUrl } })),
  };
  const ui = { notify: vi.fn(), setStatus: vi.fn() };
  const sessionManager = { getSessionId: () => "test-session" };
  const ctx = { model, modelRegistry: registry, sessionManager, ui, hasUI: true } as unknown as ExtensionCommandContext;
  return { fetch, ctx, registry, ui, model };
}

test("the command searches directly with the active Codex model and cleans up its status", async () => {
  const { fetch, ctx, ui } = setup();
  const registerCommand = vi.fn<ExtensionAPI["registerCommand"]>();
  codexSearch({ registerTool: vi.fn(), registerCommand, on: vi.fn() } as unknown as ExtensionAPI);
  const [name, command] = registerCommand.mock.calls[0];
  expect(name).toBe("codex-search");
  await command.handler("  ", ctx);
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockResolvedValueOnce(Response.json({ output: "\x1b[31m台灣\x1b[0m\n第二行" }));
  await command.handler("  台灣  ", ctx);
  expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toMatchObject({
    model: "gpt-6.3-astra",
    commands: { search_query: [{ q: "台灣" }], response_length: "short" },
  });
  expect(ui.notify).toHaveBeenLastCalledWith("台灣\n第二行", "info");
  expect(ui.setStatus).toHaveBeenLastCalledWith(name, undefined);
});

test("supplements missing source URLs once and ignores unsafe links and unrelated result types", async () => {
  const { ctx, fetch } = setup();
  const result = { type: "text_result", ref_id: "turn0search1", url: "https://example.org/b" };
  fetch.mockResolvedValueOnce(
    Response.json({
      output: "See https://example.org/a",
      results: [
        { ...result, url: "https://example.org/a" },
        result,
        result,
        null,
        { ...result, url: "file:///tmp/example" },
        { ...result, type: "unused", url: "https://example.org/c" },
      ],
    }),
  );
  expect((await search(ctx, query)).text).toBe("See https://example.org/a\n[turn0search1] https://example.org/b");
});

test("the schema accepts combined commands and rejects malformed or empty operations", async () => {
  expect(
    Check(parameters, {
      ...query,
      literature_search_query: [{ q: "attention" }],
      image_query: [{ q: "waterfalls" }],
      open: [{ ref_id: "https://example.org" }],
      click: [{ ref_id: "turn0view0", id: 3 }],
      find: [{ ref_id: "turn0view0", pattern: "install" }],
      screenshot: [{ ref_id: "turn1view1", pageno: 0 }],
      response_length: "long",
    }),
  ).toBe(true);
  for (const invalid of [
    {},
    { search_query: [] },
    { search_query: [{ q: " " }] },
    { click: [{ ref_id: "x", id: -1 }] },
    { ...query, response_length: "huge" },
    { ...query, settings: {} },
  ])
    expect(Check(parameters, invalid)).toBe(false);
  const { ctx, registry } = setup();
  await expect(search(ctx, { response_length: "short" })).rejects.toThrow("at least one");
  expect(registry.getProviderAuth).not.toHaveBeenCalled();
});

test("rejects custom endpoints, missing OAuth, invalid tokens and credential lookup errors before sending", async () => {
  const { ctx, registry, fetch, model } = setup();
  model.baseUrl = "https://example.org";
  await expect(search(ctx, query)).rejects.toThrow("standard ChatGPT backend");
  model.baseUrl = baseUrl;
  registry.isUsingOAuth = () => false;
  await expect(search(ctx, query)).rejects.toThrow("/login");
  expect(registry.getProviderAuth).not.toHaveBeenCalled();
  registry.isUsingOAuth = () => true;
  registry.getProviderAuth.mockResolvedValueOnce({ auth: { apiKey: token, baseUrl: "https://example.org" } });
  registry.getProviderAuth.mockResolvedValueOnce({ auth: { apiKey: "invalid", baseUrl } });
  registry.getProviderAuth.mockRejectedValueOnce(new Error("private"));
  for (let i = 0; i < 3; i++) await expect(search(ctx, query)).rejects.toThrow(/^Sign in .*\/login/);
  expect(fetch).not.toHaveBeenCalled();
});

test("cancelling while Pi refreshes auth prevents late requests", async () => {
  const { ctx, registry, fetch } = setup();
  const pending = Promise.withResolvers<{ auth: { apiKey: string; baseUrl: string } }>();
  registry.getProviderAuth.mockReturnValueOnce(pending.promise);
  const controller = new AbortController();
  const request = search(ctx, query, controller.signal);
  controller.abort();
  await expect(request).rejects.toThrow("cancelled");
  pending.resolve({ auth: { apiKey: token, baseUrl } });
  await new Promise((resolve) => setImmediate(resolve));
  expect(fetch).not.toHaveBeenCalled();
});

test("a timeout aborts the request and reports a safe error even if the transport stalls", async () => {
  const { ctx, fetch } = setup();
  const timeout = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValue(timeout.signal);
  const started = Promise.withResolvers<void>();
  fetch.mockImplementationOnce(() => {
    started.resolve();
    return new Promise(() => {});
  });
  const request = search(ctx, query);
  await started.promise;
  timeout.abort();
  await expect(request).rejects.toThrow("timed out");
  expect(fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

test.each([401, 403, 429, 503])("HTTP %i reports status without leaking response text or retrying", async (status) => {
  const { ctx, fetch } = setup();
  fetch.mockResolvedValueOnce(new Response("private", { status }));
  const request = search(ctx, query);
  await expect(request).rejects.toThrow(`HTTP ${status}`);
  await expect(request).rejects.not.toThrow("private");
  expect(fetch).toHaveBeenCalledOnce();
});

test("rejects malformed and oversized responses and truncates long UTF-8 text safely", async () => {
  const { ctx, fetch } = setup();
  fetch.mockResolvedValueOnce(new Response("private"));
  fetch.mockResolvedValueOnce(Response.json({ output: { text: "private" } }));
  fetch.mockResolvedValueOnce(Response.json({ output: "x".repeat(2 * 1024 * 1024) }));
  fetch.mockResolvedValueOnce(Response.json({ output: "字".repeat(20_000) }));
  await expect(search(ctx, query)).rejects.toThrow("invalid response");
  await expect(search(ctx, query)).rejects.toThrow("invalid response");
  await expect(search(ctx, query)).rejects.toThrow("exceeded");
  const { text } = await search(ctx, query);
  expect(text).toMatch(/^字+\n\[Truncated/);
});
