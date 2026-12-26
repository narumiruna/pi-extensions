import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, test, vi } from "vitest";
import { createMockPi } from "../../../test/support.js";
import {
  assertChildBootstrapCapacity,
  type ChildSelection,
  captureChildBootstrap,
  childBootstrapEnvironment,
  isAccountBinding,
  MAX_BOOTSTRAP_BYTES,
  serializeChildBootstrap,
  takeCapturedReadiness,
} from "../src/broker-credentials.js";
import { MessageBroker } from "../src/message-broker.js";
import { assertChildCommandCapacity, buildPiArgs, childReadinessProbePath, runChild } from "../src/process.js";
import { type StartJobInput, SubagentRuntime } from "../src/runtime.js";
import type { AccountBinding, BrokerCredentials, ChildAccount, ChildRequest } from "../src/types.js";
import { installFakePi } from "./child-process-fixture.js";

const binding: AccountBinding = {
  version: 1,
  name: "Private-1.user_2",
  bindingId: "ba327001-36a9-4200-853b-b865b6e40727",
};
const account: ChildAccount = { entry: "/private/fixture-auth-entry.ts", binding };
const selection: ChildSelection = { provider: "fixture", model: "exact", thinkingLevel: "medium" };
const communication: BrokerCredentials = { host: "127.0.0.1", port: 65_535, token: "a".repeat(64) };
const expectedTools = ["subagent_send", "subagent_wait"];
const input: StartJobInput = {
  ...selection,
  account,
  defaultThinkingLevel: "medium",
  task: "fixture task",
  tools: [],
  extensions: [],
  skills: [],
  toolSources: {},
  cwd: process.cwd(),
  projectTrusted: false,
};

let directory: string | undefined;

afterEach(() => {
  takeCapturedReadiness();
  vi.unstubAllEnvs();
  if (directory) rmSync(directory, { recursive: true, force: true });
  directory = undefined;
});

function fakePi(source: string): ChildRequest {
  directory = mkdtempSync(path.join(os.tmpdir(), "pi-subagents-account-"));
  vi.stubEnv("PI_PACKAGE_DIR", undefined);
  installFakePi(directory, source);
  return { ...input, cwd: directory, signal: new AbortController().signal, communication };
}

function capture(candidate: unknown, tools = expectedTools) {
  for (const [key, value] of Object.entries(childBootstrapEnvironment(tools.length > 0))) vi.stubEnv(key, value);
  return captureChildBootstrap(() => JSON.stringify({ communication, expectedTools: tools, selection: candidate }));
}

function assertPrivate(value: unknown) {
  const text = JSON.stringify(value);
  for (const marker of [binding.name, binding.bindingId, "fixture-auth-entry"]) assert.ok(!text.includes(marker));
}

test("bootstrap accepts a canonical binding and freezes it for one readiness handoff", () => {
  for (const name of ["a", "_", "Z".repeat(64), "__proto__"]) assert.ok(isAccountBinding({ ...binding, name }));
  const selected = { ...selection, account: binding };
  const captured = capture(selected);
  assert.deepEqual(captured?.selection, selected);
  assert.ok(Object.isFrozen(captured?.selection.account));
  assert.ok(captured);
  captured.selection.account = { ...binding, name: "changed" };
  const readiness = takeCapturedReadiness();
  assert.deepEqual(readiness?.selection, selected);
  assert.ok(Object.isFrozen(readiness?.selection.account));
  assert.equal(takeCapturedReadiness(), undefined);
  assert.throws(() => capture(selected, []), /invalid.*bootstrap/i);
});

test("rejects malformed, extended or noncanonical account bindings without echoing their contents", () => {
  for (const invalid of [
    null,
    [],
    account,
    { ...binding, entry: account.entry },
    { ...binding, version: 2 },
    { ...binding, version: "1" },
    { name: binding.name, version: 1 },
    ...["", " ", " leading", "trailing\n", "bad/name", "界", "a".repeat(65), 123].map((name) => ({ ...binding, name })),
    ...[
      binding.bindingId.toUpperCase(),
      binding.bindingId.replace("-4", "-5"),
      binding.bindingId.replace("-8", "-c"),
      binding.bindingId.slice(1),
      `${binding.bindingId}\n`,
      null,
    ].map((bindingId) => ({ ...binding, bindingId })),
  ]) {
    assert.equal(isAccountBinding(invalid), false);
    assert.throws(() => capture({ ...selection, account: invalid }), {
      message: "Invalid pi-subagents child bootstrap.",
    });
    assert.equal(takeCapturedReadiness(), undefined);
  }
  assert.throws(() => capture({ ...selection, account: binding, entry: account.entry }), /invalid.*bootstrap/i);
});

test("the account entry follows every attachment and counts toward the Windows command limit", () => {
  const command = {
    ...input,
    piExecutablePath: "pi",
    tools: ["codemode"],
    extensions: [{ path: "/extra.ts", tools: [] }],
  };
  const args = buildPiArgs(command);
  assert.ok(args.includes("--no-extensions"));
  assert.deepEqual(args.slice(args.indexOf("builtin:codemode"), args.indexOf("--thinking")), [
    "builtin:codemode",
    "-e",
    "/extra.ts",
    "-e",
    account.entry,
    "-e",
    childReadinessProbePath(),
  ]);
  assertPrivate(args.filter((arg) => arg !== account.entry));
  assert.throws(
    () => assertChildCommandCapacity({ ...command, account: { entry: "a".repeat(32_767), binding } }, "win32"),
    /Windows process limit/,
  );
});

test("the UTF-8 bootstrap budget includes the binding and invalid or oversized tickets never launch", async () => {
  const child = fakePi('fs.writeFileSync("launched", "yes"); process.exit(1);');
  const bound = { ...selection, account: binding };
  const bytes = Buffer.byteLength(serializeChildBootstrap({ communication, expectedTools, selection: bound }));
  const exact = { ...bound, model: bound.model + "m".repeat(MAX_BOOTSTRAP_BYTES - bytes) };
  assert.doesNotThrow(() => assertChildBootstrapCapacity(expectedTools, exact));
  assert.ok(capture(exact));
  const model = `${exact.model}界`;
  assert.doesNotThrow(() => assertChildBootstrapCapacity(expectedTools, { ...selection, model }));
  assert.throws(() => capture({ ...exact, model }), /invalid.*bootstrap/i);
  const oversized = await runChild({ ...child, model });
  assert.match(oversized.error ?? "", /child bootstrap size limit/i);
  const invalid = await runChild({ ...child, account: { ...account, binding: { ...binding, bindingId: "bad" } } });
  assert.equal(invalid.state, "failed");
  assertPrivate([oversized, invalid]);
  assert.equal(existsSync(path.join(child.cwd, "launched")), false);
});

test("only the bound child receives a ticket on the private pipe and drops inherited PI_ACCOUNT", async () => {
  vi.stubEnv("PI_ACCOUNT", "inherited-name");
  const child = fakePi(`
import assert from "node:assert/strict";
async function handle(command) {
  const bound = command.message === "Task: fixture task";
  const ticket = ${JSON.stringify(binding)};
  assert.deepEqual(selection, { ...${JSON.stringify(selection)}, ...(bound ? { account: ticket } : {}) });
  assert.equal(process.argv.includes(${JSON.stringify(account.entry)}), bound);
  assert.equal(process.env.PI_ACCOUNT, bound ? undefined : "inherited-name");
  for (const key of [ticket.name, ticket.bindingId]) {
    assert.ok(!JSON.stringify([process.argv, process.env, command]).includes(key));
  }
  assert.ok(!JSON.stringify(childBootstrap).includes(${JSON.stringify(account.entry)}));
  respond(command);
  event(message("ok"));
  event({ type: "agent_settled" });
}`);
  assert.equal((await runChild(child)).result, "ok");
  assert.equal((await runChild({ ...child, task: "native", account: undefined })).result, "ok");
  assert.equal(process.env.PI_ACCOUNT, "inherited-name");
});

test("ordinary prose is unchanged when a matching word or punctuation is the account name", async () => {
  const prose = "I did a review of the work and marked redacted sections with a .";
  const child = fakePi(`
async function handle(command) {
  respond(command);
  event(message(${JSON.stringify(prose)}));
  event({ type: "agent_settled" });
}`);
  for (const name of ["work", "a", "redacted", ".", "I"]) {
    const result = await runChild({ ...child, account: { ...account, binding: { ...binding, name } } });
    assert.equal(result.result, prose);
  }
});

test("withholds echoed bindings from child output, assistant errors and split stderr", async () => {
  const child = fakePi(`
async function handle(command) {
  respond(command);
  const entry = process.argv[process.argv.lastIndexOf("-e") - 1];
  const { name, bindingId } = selection.account;
  fs.writeSync(2, "x".repeat(9000) + " stderr: " + entry + " " + bindingId.slice(0, -8));
  await new Promise((resolve) => setImmediate(resolve));
  fs.writeSync(2, bindingId.slice(-8));
  await new Promise((resolve) => setImmediate(resolve));
  fs.writeSync(2, " " + name);
  const output = message("result: " + JSON.stringify(selection.account), "error");
  output.message.errorMessage = "diagnostic: " + entry;
  event(output);
  event({ type: "agent_settled" });
}`);
  const result = await runChild(child);
  assert.equal(result.state, "partial");
  assert.match(result.result ?? "", /withheld/);
  assert.match(result.error ?? "", /diagnostic: \[attachment path\]/);
  assert.match(result.error ?? "", /diagnostics were withheld/);
  assertPrivate(result);
});

test("queued jobs keep a frozen copy outside displays, wait results and completion messages", async () => {
  const mock = createMockPi();
  const broker = new MessageBroker({ onMessage() {} });
  const runtime = new SubagentRuntime(mock.pi, broker);
  const original = { entry: account.entry, binding: { ...binding } };
  const requests: ChildRequest[] = [];
  const detail = JSON.stringify(account);
  try {
    await broker.start();
    runtime.beginSession();
    const job = runtime.start({ ...input, account: original }, async (request) => {
      requests.push(request);
      return { state: "partial", result: detail, error: detail, limitations: [detail], truncated: false };
    });
    original.entry = "/changed.ts";
    original.binding.name = "another-user";
    original.binding.bindingId = "a0bb11c2-2465-45f2-b2af-0b8fdb74a612";
    assertPrivate([job, runtime.activeJobsForDisplay(), runtime.inspectJobs()]);
    const result = await runtime.wait(job.jobId, undefined);
    assert.equal(result.state, "partial");
    const received = requests[0]?.account;
    assert.deepEqual(received, account);
    assert.ok(Object.isFrozen(received) && Object.isFrozen(received.binding));
    const failed = runtime.start(input, async () => {
      throw new Error(detail);
    });
    const failure = await runtime.wait(failed.jobId, undefined);
    assert.equal(failure.state, "failed");
    assert.equal(mock.sentMessages.length, 2);
    assertPrivate([result, failure, runtime.inspectJobs(), mock.sentMessages]);
  } finally {
    await runtime.shutdown();
    await broker.shutdown();
  }
});
