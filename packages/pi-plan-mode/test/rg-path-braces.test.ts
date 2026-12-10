import assert from "node:assert/strict";
import type { ToolInfo } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import planMode from "../src/plan-mode.js";
import type { PlanModeSettings } from "../src/settings.js";
import { normalizeRgPathBraceExpansion } from "../src/tool-policy.js";
import { createMockContext, createMockPi, extensionTool } from "./support.js";
import { nativeTool } from "./tool-exposure-support.js";

const search = "rg -n 'registerTool|registerCommand' packages/pi-fleet/src/{index,tools,settings}.ts";
const explicit =
  "rg -n 'registerTool|registerCommand' 'packages/pi-fleet/src/index.ts' 'packages/pi-fleet/src/tools.ts' 'packages/pi-fleet/src/settings.ts'";

test("native Bash expands fixed rg paths without changing the surrounding command list", async () => {
  const batch = (command: string) =>
    `  rg -n 'sync|debug' packages/pi-sync --glob '!*.lock' | head -160; printf '\\nFleet entry points\\n';  ${command}\t| head -220; wc -l README.md  `;
  await withShell({}, async ({ start, call }) => {
    await start();
    for (const nested of [false, true]) {
      const input = { command: batch(search), timeout: 300 };
      assert.equal(await call(input, nested), undefined);
      assert.deepEqual(input, { command: batch(explicit), timeout: 300 });
    }
  });
});

test("expands only literal path arguments and preserves their order and spacing", () => {
  assert.equal(
    normalizeRgPathBraceExpansion("rg 'entry{2,3}' src/lib/pre-{tools,index}.ts\tREADME.md  test/{b,a,b}"),
    "rg 'entry{2,3}' 'src/lib/pre-tools.ts' 'src/lib/pre-index.ts'\tREADME.md  'test/b' 'test/a' 'test/b'",
  );
  assert.equal(
    normalizeRgPathBraceExpansion(`${search} && ${search} || ${search}`),
    `${explicit} && ${explicit} || ${explicit}`,
  );
  assert.equal(normalizeRgPathBraceExpansion("rg -n 'entry' 'src/{a,b}.ts'"), undefined);
  assert.equal(normalizeRgPathBraceExpansion(explicit), undefined);
});

test("does not normalize unsupported shell syntax, argument layouts, or path forms", () => {
  const unsupported = [
    "rg -i 'entry' src/{a,b}.ts",
    "rg -n '-entry' src/{a,b}.ts",
    "rg -n unquoted src/{a,b}.ts",
    "rg -n 'entry' src/{a,b}.ts --glob '*.ts'",
    "wc -l src/{a,b}.ts",
    ...[
      "{a,b}.ts",
      "src/{a..z}.ts",
      "src/{a,{b,c}}.ts",
      "src/{a}.ts",
      "src/{a,}.ts",
      "src/{a,-b}.ts",
      "src/{a,..}.ts",
      "src/{a,b}.ts{}",
      "src/{a,b}/*.ts",
      "src/{a,b}$EXT",
      "src/{a,b}.ts\u00a0",
      "src/{a,b}.ts other/*.ts",
      "src/{a,b}.ts > output",
      "src/{a,b}.ts\nwc -l README.md",
      "/src/{a,b}.ts",
      "src/../{a,b}.ts",
    ].map((paths) => `rg -n 'entry' ${paths}`),
  ];
  for (const command of unsupported) {
    assert.equal(normalizeRgPathBraceExpansion(command), undefined, command);
  }
});

test("limits paths produced per group and per Bash call", () => {
  const names = Array.from({ length: 33 }, (_, index) => `file${index}`);
  const batch = (groups: number, size: number) =>
    Array.from({ length: groups }, () => `rg 'entry' src/{${names.slice(0, size).join(",")}}.ts`).join("; ");
  assert.ok(normalizeRgPathBraceExpansion(batch(4, 32)));
  assert.equal(normalizeRgPathBraceExpansion(batch(1, 33)), undefined);
  assert.equal(normalizeRgPathBraceExpansion(batch(5, 32)), undefined);
});

test("rejects the whole call without applying a partial rewrite", async () => {
  await withShell({}, async ({ start, call }) => {
    await start();
    for (const command of [`${search}; touch output`, `touch output && ${search}`, `${search}; ${search} > output`]) {
      const input = { command };
      assert.equal((await call(input))?.block, true);
      assert.equal(input.command, command);
    }
  });
});

test("keeps inactive mode, allowlist denials, overrides, and PowerShell unchanged", async () => {
  await withShell({}, async ({ call }) => {
    const input = { command: search };
    assert.equal(await call(input), undefined);
    assert.equal(input.command, search);
  });
  for (const options of [
    { settings: { defaultPlanTools: [] } },
    { tool: extensionTool("bash") as ToolInfo, settings: { defaultPlanTools: ["bash"] } },
    { tool: nativeTool("powershell", "direct", "powershell") },
  ]) {
    await withShell(options, async ({ start, call }) => {
      await start();
      const input = { command: search };
      assert.equal((await call(input))?.block, true);
      assert.equal(input.command, search);
    });
  }
});

test("keeps previously admitted commands and configured segment trust unchanged", async () => {
  await withShell({ settings: { safeSubcommands: { rg: ["-n"], inspect: ["metadata"] } } }, async ({ start, call }) => {
    await start();
    for (const command of [explicit, search, `${search}; inspect metadata`]) {
      const input = { command };
      assert.equal(await call(input), undefined);
      assert.equal(input.command, command);
    }
  });
  const trusted = "inspect metadata";
  assert.equal(
    normalizeRgPathBraceExpansion(`${search}; ${trusted}`, { inspect: ["metadata"] }),
    `${explicit}; ${trusted}`,
  );
});

async function withShell(
  options: { tool?: ToolInfo; settings?: Partial<PlanModeSettings> },
  run: (shell: {
    start(): Promise<void>;
    call(input: { command: string; timeout?: number }, nested?: boolean): Promise<{ block?: boolean } | undefined>;
  }) => Promise<void>,
) {
  const tool = options.tool ?? nativeTool("bash", "direct", "bash");
  const mock = createMockPi({ allTools: [tool], activeTools: [tool.name] });
  planMode(mock.pi, {
    readSettings: async () => ({ kind: "loaded", settings: { thinkingLevel: "inherit", ...options.settings } }),
  });
  const { ctx } = createMockContext();
  const hook = mock.events.get("tool_call")?.[0];
  assert.ok(hook);
  await mock.events.get("session_start")?.[0]?.({ reason: "startup" }, ctx);
  try {
    await run({
      async start() {
        await mock.commands.get("plan")?.handler("start", ctx);
        await mock.events.get("context_with_system")?.[0]?.({ messages: [] }, ctx);
      },
      async call(input, nested) {
        return (await hook({ toolName: tool.name, input, ...(nested ? { parentToolCallId: "outer" } : {}) }, ctx)) as
          | { block?: boolean }
          | undefined;
      },
    });
  } finally {
    await mock.events.get("session_shutdown")?.[0]?.({ reason: "exit" }, ctx);
  }
}
