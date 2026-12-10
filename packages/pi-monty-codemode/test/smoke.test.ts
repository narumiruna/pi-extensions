import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
  type AgentSession,
  type AgentSessionEvent,
  createAgentSession,
  DefaultResourceLoader,
  ModelRegistry,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { expect, test } from "vitest";

const toolName = "monty-codemode";
type ToolEnd = Extract<AgentSessionEvent, { type: "tool_execution_end" }>;

function resultText(event: ToolEnd): string {
  const [content] = event.result.content;
  assert.equal(content?.type, "text");
  return content.text;
}

test("Monty Codemode runs through Pi without native codemode", { timeout: 20_000 }, async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-monty-smoke-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = root;
  let session: AgentSession | undefined;

  try {
    const cases: Parameters<typeof fauxToolCall>[1][] = [
      { code: "saved = 1\nprint(len(data['prices']))\nsum(data['prices'])", input: { prices: [100, 250, 50] } },
      { code: "saved" },
      { code: "data" },
      { code: "x = 5" },
      { code: "data", input: { child: { __monty_type__: "ordinary key", items: [true, null] } } },
      { code: "if:" },
      { code: "print('before')\n1 / 0" },
      { code: "{1: 'integer key'}" },
      { code: "1 << 100" },
      { code: "'x' * 20000" },
      { code: "print('x' * 9000)" },
      { code: "while True: pass" },
      { code: "from pathlib import Path\nPath('/AGENTS.md').read_text()" },
      { code: "1", extra: true },
      { code: "import sys\nprint('warning', file=sys.stderr)\nTrue" },
      { code: "data", input: { oversized: "x".repeat(65_536) } },
      { code: "str(1 << 100)" },
    ];

    const faux = createFauxCore({ api: "monty-test", provider: "monty-test", models: [{ id: "fixture" }] });
    faux.setResponses([
      fauxAssistantMessage(cases.map((args, i) => fauxToolCall(toolName, args, { id: `monty-${i}` }))),
      fauxAssistantMessage("done"),
    ]);

    const runtime = await ModelRuntime.create({ credentials: new InMemoryCredentialStore(), modelsPath: null });
    const registry = new ModelRegistry(runtime);
    registry.registerProvider(faux.provider, {
      api: faux.api,
      baseUrl: "http://localhost",
      apiKey: "local-fixture",
      streamSimple: faux.streamSimple,
      models: faux.models,
    });
    const model = registry.find(faux.provider, "fixture");
    assert.ok(model);

    const settingsManager = SettingsManager.inMemory({
      defaultTools: [toolName],
      compaction: { enabled: false },
      retry: { enabled: false },
    });
    const resourceLoader = new DefaultResourceLoader({
      cwd: root,
      agentDir: root,
      settingsManager,
      noExtensions: true,
      noSkills: true,
      noContextFiles: true,
      additionalExtensionPaths: [resolve("packages/pi-monty-codemode")],
    });
    await resourceLoader.reload();
    const loaded = resourceLoader.getExtensions();
    assert.deepEqual(loaded.errors, []);
    assert.deepEqual(
      loaded.extensions.map((extension) => [...extension.tools.keys()]),
      [[toolName]],
    );

    ({ session } = await createAgentSession({
      cwd: root,
      agentDir: root,
      modelRuntime: runtime,
      model,
      resourceLoader,
      settingsManager,
      sessionManager: SessionManager.inMemory(root),
    }));
    const errors: unknown[] = [];
    await session.bindExtensions({ mode: "print", onError: (error) => errors.push(error) });
    await session.reload();

    assert.deepEqual(session.getActiveToolNames(), [toolName]);
    const results = new Map<string, ToolEnd>();
    const unsubscribe = session.subscribe((event) => {
      if (event.type === "tool_execution_end") results.set(event.toolCallId, event);
    });
    try {
      await session.prompt("Execute the fixture snippets.");
    } finally {
      unsubscribe();
    }
    assert.deepEqual(errors, []);
    assert.equal(results.size, cases.length);

    function result(i: number) {
      const event = results.get(`monty-${i}`);
      assert.ok(event);
      return event;
    }
    function success(i: number, value: unknown, stdout = "", stderr = "") {
      const event = result(i);
      const expected = { ok: true, result: value, stdout, stderr };
      assert.equal(event.isError, false);
      assert.deepEqual(event.result.structuredContent, expected);
      assert.deepEqual(JSON.parse(resultText(event)), expected);
    }
    function failure(i: number, kind: string, messagePattern: RegExp, stdout = "") {
      const event = result(i);
      assert.equal(event.isError, true);
      expect(event.result.structuredContent).toMatchObject({
        ok: false,
        error: { kind, message: expect.stringMatching(messagePattern) },
        stdout,
        stderr: "",
      });
      assert.deepEqual(JSON.parse(resultText(event)), event.result.structuredContent);
    }

    success(0, 400, "3\n");
    failure(1, "runtime", /NameError/);
    success(2, {});
    success(3, null);
    success(4, cases[4].input);
    failure(5, "syntax", /SyntaxError/);
    failure(6, "runtime", /ZeroDivisionError/, "before\n");
    failure(7, "output", /dict keys/);
    failure(8, "output", /not JSON-compatible/);
    failure(9, "limit", /16 KiB/);
    failure(10, "limit", /MemoryError/);
    failure(11, "limit", /TimeoutError/);
    failure(12, "runtime", /PermissionError/);
    assert.equal(result(13).isError, true);
    assert.match(resultText(result(13)), /extra/);
    success(14, true, "", "warning\n");
    failure(15, "limit", /64 KiB/);
    success(16, "1267650600228229401496703205376");
  } finally {
    try {
      await session?.dispose();
    } finally {
      if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
      await rm(root, { recursive: true, force: true });
    }
  }
});
