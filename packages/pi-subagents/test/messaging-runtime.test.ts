import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { test } from "vitest";

test("real Pi and its generated RPC child exchange requests and replies without a TCP listener", async ({ signal }) => {
  const manifest = new URL("../package.json", import.meta.resolve("@earendil-works/pi-coding-agent"));
  const { bin } = JSON.parse(await readFile(manifest, "utf8"));
  const packageDirectory = resolve("packages/pi-subagents");
  const root = await mkdtemp(join(tmpdir(), "pi-subagents-messaging-"));
  try {
    const pi = promisify(execFile)(
      process.execPath,
      [
        fileURLToPath(new URL(bin.pi, manifest)),
        "--print",
        "--offline",
        "--no-session",
        "--no-extensions",
        "--no-skills",
        "--no-prompt-templates",
        "--no-context-files",
        "--no-themes",
        "--no-mcp",
        "--approve",
        "-e",
        join(packageDirectory, "test/fixtures/messaging-provider.ts"),
        "-e",
        packageDirectory,
        "--tools",
        "subagent_spawn,subagent_wait,subagent_send",
        "--provider",
        "messaging-test",
        "--model",
        "fixture",
        "Exchange messages.",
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
          PI_CODING_AGENT_DIR: join(root, "agent"),
          PI_OFFLINE: "1",
        },
        signal,
        timeout: 4_000,
      },
    );
    pi.child.stdin?.end();
    const { stdout, stderr } = await pi;
    assert.equal(stdout.trim(), "Child completed: green", stderr);
    const pid = Number(await readFile(join(root, "child.pid"), "utf8"));
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
