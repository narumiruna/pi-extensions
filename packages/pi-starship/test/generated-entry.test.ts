import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { DefaultResourceLoader, type ExtensionContext, SettingsManager } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import piStarship from "../dist/index.js";

async function emit(
  events: ReadonlyMap<string, Array<(...args: unknown[]) => unknown>>,
  name: string,
  ...args: unknown[]
) {
  for (const handler of events.get(name) ?? []) await handler(...args);
}

test("declared generated entry preserves registration and lifecycle behavior", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-starship-generated-entry-"));
  const agentDir = join(root, "agent");
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  try {
    const mock = createMockPi();
    mock.rawPi.getThinkingLevel = () => "off";
    piStarship(mock.pi);
    assert.ok(mock.commands.has("starship"));
    assert.ok(mock.events.has("session_start"));
    assert.ok(mock.events.has("session_shutdown"));
    assert.ok(mock.events.has("ui_prompt_start"));
    assert.ok(mock.events.has("ui_prompt_end"));

    const context = createMockContext({ mode: "tui" });
    await emit(mock.events, "session_start", {}, context.ctx);
    assert.equal(existsSync(agentDir), false);
    assert.equal(context.footer, undefined);

    await mock.commands.get("starship")?.handler("help", context.ctx);
    assert.match(context.notifications.at(-1)?.message ?? "", /\/starship settings/u);

    await emit(mock.events, "session_shutdown", {}, context.ctx);
    assert.equal(context.footer, undefined);
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    rmSync(root, { force: true, recursive: true });
  }
});

test.skipIf(process.platform === "win32")(
  "package-directory Jiti entry renders an MR through the CLI and loads a lazy command",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-starship-gitlab-entry-"));
    const agentDir = join(root, "agent");
    const binDir = join(root, "bin");
    const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
    const previousPath = process.env.PATH;
    try {
      mkdirSync(agentDir);
      mkdirSync(binDir);
      writeFileSync(join(agentDir, "pi-starship.toml"), "format = '$gitlab_mr'\n[gitlab_mr]\ndisabled = false\n");
      writeFileSync(
        join(binDir, "glab"),
        `#!/bin/sh
case "$*" in
  'mr view --output json') printf '%s' '{"iid":42,"state":"opened","draft":false,"target_project_id":9,"head_pipeline":{"status":"success"}}' ;;
  'api --method GET projects/9/merge_requests/42/reviewers?per_page=100') printf '%s' '[{"user":{"id":1},"state":"approved"}]' ;;
  'api --method GET projects/9/merge_requests/42/approvals') printf '%s' '{"approved":true,"approvals_left":0,"approved_by":[{"user":{"id":1}}]}' ;;
  *) exit 1 ;;
esac
`,
        { mode: 0o700 },
      );
      process.env.PI_CODING_AGENT_DIR = agentDir;
      process.env.PATH = [binDir, previousPath].filter(Boolean).join(delimiter);
      const loader = new DefaultResourceLoader({
        cwd: root,
        agentDir,
        settingsManager: SettingsManager.inMemory({}),
        additionalExtensionPaths: [join(import.meta.dirname, "..")],
      });
      await loader.reload();
      const loaded = loader.getExtensions();
      assert.deepEqual(loaded.errors, []);
      assert.equal(loaded.extensions.length, 1);
      const extension = loaded.extensions[0];
      assert.ok(extension);
      loaded.runtime.getThinkingLevel = () => "off";
      const context = createMockContext({ mode: "tui", cwd: root });
      try {
        for (const handler of extension.handlers.get("session_start") ?? []) {
          await handler({ type: "session_start", reason: "startup" }, context.ctx);
        }
        const install = context.footer as NonNullable<Parameters<ExtensionContext["ui"]["setFooter"]>[0]>;
        assert.equal(typeof install, "function");
        const ready = Promise.withResolvers<string>();
        const inspect = () => {
          const text = stripVTControlCharacters(component.render(80).join("\n")).trim();
          if (text.includes("!42")) ready.resolve(text);
        };
        const component = install(
          { requestRender: inspect } as never,
          { colors: {} } as never,
          {
            getGitBranch: () => null,
            getExtensionStatuses: () => new Map(),
            onBranchChange: () => () => {},
          } as never,
        );
        assert.equal(stripVTControlCharacters(component.render(80).join("\n")).trim(), "");
        assert.equal(await ready.promise, "MR !42 · R✓");
        const command = extension.commands.get("starship");
        assert.ok(command);
        await command.handler("help", context.ctx);
        assert.match(context.notifications.at(-1)?.message ?? "", /\/starship settings/u);
      } finally {
        for (const handler of extension.handlers.get("session_shutdown") ?? []) {
          await handler({ type: "session_shutdown" }, context.ctx);
        }
      }
      assert.equal(context.footer, undefined);
    } finally {
      if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
      if (previousPath === undefined) delete process.env.PATH;
      else process.env.PATH = previousPath;
      rmSync(root, { force: true, recursive: true });
    }
  },
);
