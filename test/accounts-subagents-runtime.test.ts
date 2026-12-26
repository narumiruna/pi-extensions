import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { beforeEach, describe, type TestContext, test } from "vitest";
import type { Observation, Script } from "./accounts-subagents-transport.js";

const cli = resolve("node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js");
const transport = pathToFileURL(resolve("test/accounts-subagents-transport.ts")).href;
const accounts = resolve("packages/pi-accounts");
const subagents = resolve("packages/pi-subagents");
const openai = { provider: "openai", model: "gpt-5.5" };
const codex = { provider: "openai-codex", model: "gpt-5.6-luna" };
const work = "a1-work-canary";
const personal = "a1-personal-canary";

function apiKey(identity: string) {
  return { type: "api_key", key: `synthetic-${identity}` };
}

function oauth(identity: string, accountId: string) {
  const payload = JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: accountId } });
  return {
    type: "oauth",
    access: `synthetic-${identity}.${Buffer.from(payload).toString("base64url")}.fake`,
    refresh: "synthetic-refresh",
    expires: Date.now() + 3_600_000,
    accountId,
  };
}

const scenarios = {
  switch: "/accounts selects a nondefault API key and a later parent switch leaves the child unchanged",
  environment: "PI_ACCOUNT works without a built-in login when subagents loads first",
  source: "local source entries load the source companion and bind a legacy account",
  installed: "installed user packages use the account companion without CLI extension paths",
  codex: "PI_ACCOUNT preserves the named Codex OAuth overlay in both processes",
  refresh: "a cross-provider Codex child uses renewed OAuth credentials for the same binding",
  renew: "an expiring child account is renewed by the parent, never by the child",
  cancelRefresh: "cancelling the child after OAuth rotation does not lose the new refresh token",
  replace: "a same-name replacement stops the second child request instead of using the new or built-in key",
  builtin: "the native login still works with both packages and no named selection",
  subagents: "subagents alone uses the native login despite a named startup default on disk",
  accounts: "accounts alone keeps /accounts local to one session",
};
type Scenario = keyof typeof scenarios;

async function prepare(root: string, scenario: Scenario) {
  const agent = join(root, "agent");
  await mkdir(agent);
  const save = (name: string, value: object) => writeFile(join(agent, name), JSON.stringify(value), { mode: 0o600 });
  const bindingId = randomUUID();
  const renew = scenario === "renew" || scenario === "cancelRefresh";
  const target = renew || scenario === "refresh" || scenario === "codex" ? codex : openai;
  const script: Script = {
    target,
    work,
    switchParent: scenario === "switch",
    spawnAfterRefresh: scenario === "refresh" || scenario === "cancelRefresh",
    cancelRefresh: scenario === "cancelRefresh",
    renewedAccess: renew ? oauth("renewed", "acct-work").access : undefined,
    accountsOnly: scenario === "accounts",
    forbidden: [work, personal, bindingId, "synthetic-", "bindingId"],
    update: renew
      ? { ...oauth("work", "acct-work"), bindingId, expires: 1 }
      : scenario === "refresh"
        ? { ...oauth("renewed", "acct-work"), bindingId }
        : scenario === "replace"
          ? { ...apiKey("replacement"), bindingId: randomUUID() }
          : undefined,
  };
  const active =
    scenario === "builtin"
      ? undefined
      : script.update || scenario === "source" || scenario === "installed"
        ? work
        : personal;
  const credential = (id: string) => (target === codex ? oauth(id, `acct-${id}`) : apiKey(id));
  const selected = scenario === "source" ? credential("work") : { ...credential("work"), bindingId };
  await save("pi-accounts.json", {
    version: 1,
    providers: {
      [target.provider]: {
        active,
        accounts: { [personal]: credential("personal"), [work]: selected },
      },
    },
  });
  if (scenario === "codex") await save("auth.json", { "openai-codex": oauth("builtin", "acct-builtin") });
  else if (scenario !== "environment") await save("auth.json", { openai: apiKey("builtin") });
  await save("settings.json", {
    transport: "sse",
    retry: { enabled: false },
    compaction: { enabled: false },
    ...(scenario === "installed" ? { packages: [accounts, subagents] } : {}),
  });
  await save("script.json", script);
  await writeFile(join(root, "example.txt"), "example content");
  await writeFile(join(agent, "requests.jsonl"), "");
  return { agent, script };
}

async function startPi(scenario: Scenario, { signal, onTestFinished }: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "accounts-subagents-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const { agent, script } = await prepare(root, scenario);
  const parent = scenario === "codex" ? codex : openai;
  const extensions = scenario === "subagents" ? [subagents] : script.accountsOnly ? [accounts] : [accounts, subagents];
  const override = scenario === "environment" || scenario === "codex";
  if (override) extensions.reverse();
  const entry = (path: string) => (scenario === "source" ? join(path, "src/index.ts") : path);
  signal.throwIfAborted();
  const pi = spawn(
    process.execPath,
    [
      cli,
      "--mode",
      "rpc",
      "--offline",
      "--no-session",
      ...(scenario === "installed" ? [] : ["--no-extensions"]),
      "--no-skills",
      "--no-prompt-templates",
      "--no-mcp",
      "--no-themes",
      "--no-context-files",
      "--approve",
      "--provider",
      parent.provider,
      "--model",
      parent.model,
      ...(scenario === "installed" ? [] : extensions.flatMap((path) => ["-e", entry(path)])),
      ...(script.accountsOnly ? ["--no-tools"] : ["--tools", "subagent_spawn,subagent_wait,subagent_cancel"]),
    ],
    {
      cwd: root,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        HOME: root,
        USERPROFILE: root,
        XDG_CONFIG_HOME: root,
        XDG_CACHE_HOME: root,
        PI_CODING_AGENT_DIR: agent,
        PI_OFFLINE: "1",
        PI_TELEMETRY: "0",
        NODE_OPTIONS: `--import=${transport}`,
        ...(override ? { PI_ACCOUNT: work } : {}),
      },
    },
  );
  const closed = once(pi, "close");
  let diagnostics = "";
  pi.stdin.on("error", (error) => {
    diagnostics += error.message;
  });
  pi.stderr.on("data", (data) => {
    diagnostics += data;
  });
  const abort = () => pi.kill("SIGKILL");
  signal.addEventListener("abort", abort, { once: true });
  onTestFinished(async () => {
    signal.removeEventListener("abort", abort);
    if (pi.exitCode === null && pi.signalCode === null) abort();
    await closed;
  });
  const send = (command: object) => pi.stdin.write(`${JSON.stringify(command)}\n`);
  const lines = createInterface({ input: pi.stdout })[Symbol.asyncIterator]();
  send({ type: "get_commands", id: "ready" });
  while (true) {
    const { done, value: line } = await lines.next();
    assert.ok(!done, `Pi exited before get_commands: ${diagnostics}`);
    const record = JSON.parse(line);
    if (record.type !== "response") {
      diagnostics += line;
      continue;
    }
    assert.equal(record.id, "ready", line);
    assert.equal(record.success, true, line);
    const command = record.data.commands.find((item: { name: string }) => item.name === "accounts");
    if (scenario === "subagents") assert.equal(command, undefined);
    else {
      assert.equal(command?.source, "extension", diagnostics);
      if (scenario === "installed") assert.equal(command.sourceInfo.origin, "package");
      assert.equal(command.sourceInfo.path, join(accounts, scenario === "source" ? "src/index.ts" : "dist/index.ts"));
    }
    break;
  }

  return async function exercise() {
    const prompt = (message: string) => send({ type: "prompt", message, id: message });
    let selection = work;
    let settled = 0;
    let wait: { state: string; result?: string; error?: string; timedOut: boolean } | undefined;
    prompt(script.switchParent || script.accountsOnly ? "/accounts" : "Run");
    for await (const line of lines) {
      const record = JSON.parse(line);
      if (record.type === "extension_ui_request" && record.method === "select") {
        const value = record.title.startsWith("Accounts\n") ? "Switch OpenAI account" : selection;
        assert.ok(record.options.includes(value), line);
        send({ type: "extension_ui_response", id: record.id, value });
      } else if (record.type === "response") {
        assert.equal(record.success, true, line);
        if (record.id === "/accounts" || record.id === "new") {
          if (selection === personal) await writeFile(join(agent, "switched"), "");
          prompt(settled ? "Continue" : "Run");
        }
      } else if (record.type === "tool_execution_end") {
        assert.equal(record.isError, false, line);
        assert.ok(!script.forbidden.some((marker) => line.includes(marker)), "Account data in an RPC tool result");
        if (record.toolName === "subagent_cancel") {
          assert.equal(record.result.details.state, "cancelled");
          assert.equal(await readFile(join(agent, "grant"), "utf8"), "parent");
          await writeFile(join(agent, "cancelled"), "");
        }
        if (record.toolName === "subagent_wait") wait = record.result.details;
      } else if (record.type === "agent_settled") {
        settled++;
        if (settled === 1 && script.switchParent) {
          selection = personal;
          prompt("/accounts");
        } else if (settled === 1 && script.accountsOnly) send({ type: "new_session", id: "new" });
        else pi.stdin.end();
      } else if (record.type === "extension_error" || record.message?.errorMessage) diagnostics += line;
    }
    assert.deepEqual(await closed, [0, null], diagnostics);
    const evidence = await readFile(join(agent, "requests.jsonl"), "utf8");
    assert.ok(evidence, `No provider requests: ${diagnostics}`);
    const requests: Observation[] = evidence
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.ok(
      requests.every((entry) => !entry.leaked),
      "Account data in a provider payload or child argv/environment",
    );
    const parents = requests.filter((entry) => !entry.child).map((entry) => entry.identity);
    const children = requests.filter((entry) => entry.child);
    if (script.accountsOnly) {
      assert.deepEqual(parents, ["work", "personal"]);
      assert.deepEqual(children, []);
      return;
    }
    if (script.renewedAccess) {
      assert.equal(await readFile(join(agent, "grant"), "utf8"), "parent");
      const saved = JSON.parse(await readFile(join(agent, "pi-accounts.json"), "utf8")).providers[codex.provider]
        .accounts[work];
      assert.equal(saved.refresh, "synthetic-rotated");
      assert.equal(saved.bindingId, (script.update as { bindingId: string }).bindingId);
    }
    assert.ok(wait, diagnostics || "No subagent_wait result");
    assert.equal(wait.timedOut, false);
    const native = scenario === "builtin" || scenario === "subagents";
    assert.equal(parents[0], native || scenario === "refresh" || script.renewedAccess ? "builtin" : "work");
    if (script.switchParent) assert.equal(parents.at(-1), "personal");
    assert.ok(children.every((request) => request.model === script.target.model));
    const identities = children.map((entry) => entry.identity);
    if (scenario === "replace") {
      assert.deepEqual(identities, ["work"]);
      assert.equal(wait.state, "failed");
      assert.match(wait.error ?? "", /account/iu);
      return;
    }
    assert.equal(wait.state, "completed", JSON.stringify(wait));
    assert.equal(wait.result, "Synthetic child answer");
    assert.deepEqual(
      identities,
      native
        ? ["builtin", "builtin"]
        : script.cancelRefresh
          ? ["work", "renewed", "renewed"]
          : script.renewedAccess
            ? ["work", "renewed"]
            : script.spawnAfterRefresh
              ? ["work", "renewed", "renewed", "renewed"]
              : ["work", "work"],
    );
    assert.equal(children[script.cancelRefresh ? 2 : 1]?.readResult, true);
    if (script.spawnAfterRefresh) assert.equal(children.at(-1)?.readResult, true);
    if (scenario === "source") {
      const store = JSON.parse(await readFile(join(agent, "pi-accounts.json"), "utf8"));
      assert.ok(store.providers.openai.accounts[work].bindingId);
    }
    if (script.target === codex) {
      assert.deepEqual(
        children.map((entry) => entry.codexAccount),
        children.map(() => "acct-work"),
      );
    }
  };
}

for (const scenario of Object.keys(scenarios) as Scenario[]) {
  describe(`Pi RPC: ${scenario}`, () => {
    let exercise: () => Promise<void>;
    beforeEach(async (context) => {
      exercise = await startPi(scenario, context);
    });
    test(scenarios[scenario], () => exercise());
  });
}
