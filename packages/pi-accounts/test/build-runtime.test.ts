import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createAssistantMessageEventStream, InMemoryCredentialStore, type Usage } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { registerRuntimeBuilderContract } from "../../../test/runtime-builder-contract.js";
import { isolateAccountEnvironment } from "./isolate-account-environment.js";

isolateAccountEnvironment();

function codexCredential(accountId: string) {
  const claim = Buffer.from(JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } }));
  return {
    type: "oauth",
    access: `e30.${claim.toString("base64url")}.fixture`,
    refresh: "fixture",
    expires: 2_000_000_000_000,
  };
}

const { packageRoot, loadBuilder } = registerRuntimeBuilderContract({
  packageId: "pi-accounts",
  forbiddenEagerInputs: ["src/account-menu.ts", "src/child-auth.ts"],
  entries: { index: "src/index.ts", "child-auth": "src/child-auth.ts" },
  forbiddenEagerExternals: ["@narumitw/pi-tui-kit"],
});

test("generated runtime is loadable by Pi's Jiti resource loader", async () => {
  const builder = await loadBuilder();
  const root = await mkdtemp(join(packageRoot, ".pi-accounts-build-test-"));
  const agentDir = join(root, "agent");
  const output = join(root, "dist");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  try {
    await builder.buildRuntime({ outputDirectory: output });
    await mkdir(agentDir, { recursive: true });
    process.env.PI_CODING_AGENT_DIR = agentDir;
    const loader = new DefaultResourceLoader({
      cwd: root,
      agentDir,
      settingsManager: SettingsManager.inMemory({}),
      additionalExtensionPaths: [join(output, "index.ts")],
    });
    await loader.reload();
    const loaded = loader.getExtensions();
    assert.deepEqual(loaded.errors, []);
    assert.equal(loaded.extensions.length, 1);
    const extension = loaded.extensions[0];
    assert.ok(extension?.commands.has("accounts"));
    assert.ok(extension?.handlers.has("session_start"));
    assert.ok(extension?.handlers.has("session_shutdown"));

    const notifications: string[] = [];
    const sessionId = "generated-session";
    const ctx = {
      hasUI: false,
      model: undefined,
      modelRegistry: {},
      sessionManager: {
        getSessionId: () => sessionId,
        getEntries: () => [
          {
            type: "custom",
            customType: "pi-accounts-selection",
            data: {
              version: 1,
              sessionId,
              providers: {
                anthropic: null,
                "github-copilot": null,
                "kimi-coding": null,
                "openai-codex": null,
                openrouter: null,
                radius: null,
                xai: null,
              },
            },
          },
        ],
      },
      ui: {
        notify(message: string) {
          notifications.push(message);
        },
      },
    };
    const command = extension?.commands.get("accounts");
    assert.ok(command);
    await command.handler("", ctx as never);
    assert.match(notifications.at(-1) ?? "", /requires interactive UI/iu);

    const accountsFile = join(agentDir, "pi-accounts.json");
    await writeFile(
      accountsFile,
      JSON.stringify({
        version: 1,
        providers: {
          "openai-codex": {
            accounts: {
              work: {
                type: "oauth",
                access: "fixture-access",
                refresh: "fixture-refresh",
                expires: 2_000_000_000_000,
              },
            },
          },
        },
      }),
      { mode: 0o600 },
    );
    const choices = ["Set default account", "OpenAI Codex", "work"];
    await command.handler("", {
      ...ctx,
      mode: "rpc",
      hasUI: true,
      ui: { ...ctx.ui, select: async () => choices.shift() },
    } as never);
    assert.equal(choices.length, 0);
    assert.equal(JSON.parse(await readFile(accountsFile, "utf8")).providers["openai-codex"].active, "work");
    assert.match(notifications.at(-1) ?? "", /new sessions: work.*unchanged/u);
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    await rm(root, { force: true, recursive: true });
  }
});

test("a headless SDK child's first prompt uses the saved Codex account without Pi auth", async () => {
  const builder = await loadBuilder();
  const root = await mkdtemp(join(packageRoot, ".pi-accounts-build-test-"));
  const agentDir = join(root, "agent");
  const output = join(root, "dist");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  try {
    await builder.buildRuntime({ outputDirectory: output });
    await mkdir(agentDir);
    process.env.PI_CODING_AGENT_DIR = agentDir;
    const first = codexCredential("first");
    const second = codexCredential("second");
    await writeFile(
      join(agentDir, "pi-accounts.json"),
      JSON.stringify({ version: 1, providers: { "openai-codex": { active: "second", accounts: { first, second } } } }),
      { mode: 0o600 },
    );
    const settingsManager = SettingsManager.inMemory({});
    const loader = new DefaultResourceLoader({
      cwd: root,
      agentDir,
      settingsManager,
      noExtensions: true,
      additionalExtensionPaths: [join(output, "index.ts")],
    });
    await loader.reload();
    assert.deepEqual(loader.getExtensions().errors, []);
    assert.equal(loader.getExtensions().extensions.length, 1);
    const modelRuntime = await ModelRuntime.create({
      credentials: new InMemoryCredentialStore(),
      modelsPath: null,
      allowModelNetwork: false,
    });
    const model = modelRuntime.getModels().find((candidate) => candidate.provider === "openai-codex");
    assert.ok(model);
    const { session } = await createAgentSession({
      cwd: root,
      agentDir,
      modelRuntime,
      model,
      noTools: "all",
      resourceLoader: loader,
      sessionManager: SessionManager.inMemory(root),
      settingsManager,
    });
    try {
      const errors: string[] = [];
      const sentKeys: Array<string | undefined> = [];
      const usage: Usage = {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      };
      session.agent.streamFunction = async (requestModel) => {
        const resolved = await modelRuntime.getAuth(requestModel);
        sentKeys.push(resolved?.auth.apiKey);
        const stream = createAssistantMessageEventStream();
        stream.push({
          type: "done",
          reason: "stop",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "OK" }],
            api: requestModel.api,
            provider: requestModel.provider,
            model: requestModel.id,
            usage,
            stopReason: "stop",
            timestamp: Date.now(),
          },
        });
        return stream;
      };
      assert.equal(modelRuntime.hasConfiguredAuth("openai-codex"), false);
      await session.bindExtensions({ mode: "print", onError: ({ error }) => errors.push(error) });
      await session.prompt("Reply only OK");
      assert.deepEqual(errors, []);
      assert.deepEqual(sentKeys, [second.access]);
      assert.equal(session.messages.at(-1)?.role, "assistant");
    } finally {
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      session.dispose();
    }
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    await rm(root, { force: true, recursive: true });
  }
});
