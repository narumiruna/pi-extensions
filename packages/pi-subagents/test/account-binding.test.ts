import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { afterEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { resolveAccountAdmission } from "../src/account-binding.js";
import { registerSubagentTools } from "../src/tools.js";

const roots: string[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true });
});

const binding = { version: 1, name: "private-account", bindingId: "c75d133f-4ad4-432f-b656-2ae22fd44dd3" };
const bound = { status: "bound", binding, current: () => true, refresh: async () => true };
function harness(dir = "dist") {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pi-accounts-admission-")));
  roots.push(root);
  const baseDir = join(root, "owner");
  const path = join(baseDir, dir, "index.ts");
  const entry = join(baseDir, dir, "child-auth.ts");
  const manifest = join(baseDir, "package.json");
  mkdirSync(join(baseDir, dir), { recursive: true });
  writeFileSync(manifest, JSON.stringify({ name: "@narumitw/pi-accounts" }));
  writeFileSync(path, "");
  writeFileSync(entry, "");
  const sourceInfo = { scope: "user", baseDir, path };
  const commands = [{ name: "accounts", source: "extension", sourceInfo }];
  const mock = createMockPi();
  Object.assign(mock.pi, { getCommands: () => commands });
  const { ctx } = createMockContext({
    cwd: root,
    model: { provider: "openai", id: "gpt-4o" },
    thinkingLevel: "off",
    isProjectTrusted: () => sourceInfo.scope !== "project",
  });
  const controller = new AbortController();
  const respond = (reply: unknown) =>
    mock.rawPi.events.on("accounts:child-binding:v1", (data) => {
      const request = data as { offer(promise: Promise<unknown>): void };
      request.offer(Promise.resolve(reply));
    });
  const admit = (attachments: string[] = []) =>
    resolveAccountAdmission(mock.pi, ctx, "openai", attachments, controller.signal);
  return { mock, ctx, commands, sourceInfo, controller, respond, admit, entry, manifest, root };
}

for (const external of ["manifest", "alias"]) {
  test(`rejects an account extension hidden behind an external ${external} before launch`, async () => {
    const f = harness();
    f.respond(bound);
    const wrapper = join(f.root, "wrapper");
    mkdirSync(wrapper);
    if (external === "manifest")
      writeFileSync(join(wrapper, "package.json"), JSON.stringify({ pi: { extensions: ["../owner/dist/index.ts"] } }));
    else symlinkSync(f.sourceInfo.path, join(wrapper, "index.ts"));
    const runChild = vi.fn(async () => ({ state: "completed" as const, limitations: [], truncated: false }));
    const session = registerSubagentTools(f.mock.pi, { runChild });
    try {
      await session.startSession();
      const spawn = (f.mock.tools as unknown as ToolDefinition[]).find((tool) => tool.name === "subagent_spawn");
      assert.ok(spawn);
      await assert.rejects(
        spawn.execute(
          "spawn",
          { task: "test", extensions: [{ path: wrapper, tools: [] }] },
          undefined,
          undefined,
          f.ctx,
        ),
        /account binding could not be verified/u,
      );
      assert.equal(runChild.mock.calls.length, 0);
    } finally {
      await session.shutdown();
    }
  });
}

for (const dir of ["src", "dist"]) {
  test(`only the loaded ${dir} /accounts command selects the companion; response paths are never used`, async () => {
    const f = harness(dir);
    let active = true;
    f.respond({ ...bound, entry: "/attacker.ts", current: () => active });
    const admission = await f.admit();
    assert.deepEqual(admission?.account, { entry: f.entry, binding });
    admission?.assertCurrent();
    active = false;
    assert.throws(() => admission?.assertCurrent(), /could not be verified/u);
  });
}

for (const failure of [
  "old extension",
  "duplicate",
  "untrusted",
  "wrong package",
  "escape",
  "entry absent",
  "duplicate attachment",
  "missing owner",
  "blocked",
  "wrong version",
  "missing renewal",
  "raw error",
] as const) {
  test(`account admission fails closed: ${failure}`, async () => {
    const f = harness();
    switch (failure) {
      case "old extension":
        break;
      case "duplicate":
        f.respond(bound);
        f.respond(bound);
        break;
      case "blocked":
        f.respond({ status: "blocked" });
        break;
      case "missing renewal":
        f.respond({ ...bound, refresh: undefined });
        break;
      case "wrong version":
        f.respond({ ...bound, binding: { ...binding, version: 2 } });
        break;
      case "raw error":
        f.respond(Promise.reject(new Error("private-account")));
        break;
      default:
        f.respond(bound);
    }
    if (failure === "untrusted") f.sourceInfo.scope = "project";
    if (failure === "wrong package") writeFileSync(f.manifest, '{"name":"different"}');
    if (failure === "missing owner") f.commands.length = 0;
    if (failure === "entry absent" || failure === "escape") rmSync(f.entry);
    if (failure === "escape") {
      const outside = join(f.root, "outside.ts");
      writeFileSync(outside, "");
      symlinkSync(outside, f.entry);
    }
    await assert.rejects(f.admit(failure === "duplicate attachment" ? [f.sourceInfo.baseDir] : []), (error: Error) => {
      assert.match(error.message, /could not be verified/u);
      assert.doesNotMatch(error.message, /private-account|c75d133f/u);
      return true;
    });
  });
}

for (const reason of ["timeout", "cancel"]) {
  test(`a pending owner cannot admit after ${reason}`, async () => {
    vi.useFakeTimers();
    const f = harness();
    const pending = Promise.withResolvers<unknown>();
    f.respond(pending.promise);
    const rejected = assert.rejects(f.admit(), /could not be verified/u);
    if (reason === "cancel") f.controller.abort();
    else await vi.advanceTimersByTimeAsync(30_001);
    await rejected;
    pending.resolve(bound);
  });
}
