import assert from "node:assert/strict";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import {
  createTerminalLaunchError,
  defaultLaunchDependencies,
  isTerminalLaunchError,
} from "../src/terminals/factory.js";
import { GhosttyAdapter, GhosttyLaunchError } from "../src/terminals/ghostty.js";
import { HerdrAdapter, HerdrLaunchError } from "../src/terminals/herdr.js";
import {
  FLEET_TERMINALS,
  isDetachedTerminal,
  normalizeTerminal,
  resolveTerminalPreference,
  terminalDefinition,
  terminalPreferenceLabel,
  zmxAttachCommand,
} from "../src/terminals/registry.js";
import { RexAdapter, RexLaunchError } from "../src/terminals/rex.js";
import { TmuxAdapter, TmuxLaunchError } from "../src/terminals/tmux.js";
import { ZellijAdapter, ZellijLaunchError } from "../src/terminals/zellij.js";
import { ZmxAdapter, ZmxLaunchError } from "../src/terminals/zmx.js";

const REX_BLOCK = "block:01a26092-9619-7429-b992-b147bf7623a5";
const ZMX_SESSION = "pifleet-0123456789abcdef01234567";

const backends = [
  ["tmux", "tmux", TmuxAdapter, TmuxLaunchError, "%7"],
  ["ghostty", "Ghostty", GhosttyAdapter, GhosttyLaunchError, "terminal-new"],
  ["zellij", "Zellij", ZellijAdapter, ZellijLaunchError, "terminal_7"],
  ["herdr", "Herdr", HerdrAdapter, HerdrLaunchError, "w7C:p9"],
  ["rex", "Rex", RexAdapter, RexLaunchError, REX_BLOCK],
  ["zmx", "zmx", ZmxAdapter, ZmxLaunchError, ZMX_SESSION],
] as const;

test("terminal declarations preserve preference order and public input errors", () => {
  assert.deepEqual(
    FLEET_TERMINALS,
    backends.map(([id]) => id),
  );
  assert.equal(terminalPreferenceLabel("auto"), "Automatic");
  assert.throws(() => normalizeTerminal("unknown"), {
    message: "Pi Fleet terminal must be tmux, ghostty, zellij, herdr, rex, or zmx",
  });
  assert.throws(() => resolveTerminalPreference("auto", {}), {
    message:
      "Pi Fleet could not detect a supported terminal for defaultTerminal auto; run inside tmux, Zellij, Herdr, Rex, Ghostty, or zmx, or pin defaultTerminal in Settings",
    terminalCheckFailure: "not_detected",
  });
  assert.equal(isTerminalLaunchError(Object.assign(new Error(), { splitCreated: true })), false);
});

for (const [id, label, Adapter, LaunchError, terminalId] of backends) {
  test(`${id} supplies its own adapter, launch errors and result presentation`, () => {
    assert.equal(normalizeTerminal(id), id);
    assert.equal(terminalPreferenceLabel(id), label);
    const definition = terminalDefinition(id);
    assert.equal(definition.id, id);
    assert.equal(definition.label, label);
    assert.equal(definition.mode, id === "zmx" ? "detached" : "split");
    assert.equal(definition.embedEnvironment, !["tmux", "ghostty"].includes(id));
    assert.equal(definition.diagnosis, id === "ghostty" ? "context" : "probe");
    assert.equal(!!definition.attachCommand, id === "zmx");
    assert.deepEqual(definition.versionFields?.("1.2"), id === "ghostty" ? { ghosttyVersion: "1.2" } : undefined);
    const { createTerminal } = defaultLaunchDependencies({} as ExtensionAPI);
    const port = createTerminal(id);
    assert.ok(port instanceof Adapter);
    assert.notEqual(port, createTerminal(id));
    assert.equal("spawnDetached" in port, definition.mode === "detached");
    assert.equal("spawnSplit" in port, definition.mode === "split");
    assert.ok(isTerminalLaunchError(new LaunchError("preflight")));
    const partial = createTerminalLaunchError(id, "partial", true, terminalId);
    assert.ok(partial instanceof LaunchError);
    assert.ok(isTerminalLaunchError(partial));
    assert.equal(partial.splitCreated, true);
    assert.equal(partial.terminalId, terminalId);
    const attach = definition.attachCommand?.(terminalId);
    if (attach) assert.ok(partial.message.includes(attach));
    else assert.equal(partial.message, "partial");
  });
}

test("automatic terminal resolution uses complete environment signatures in stable order", () => {
  assert.equal(
    resolveTerminalPreference("auto", {
      TMUX: "/tmp/tmux/default,1234,0",
      TMUX_PANE: "%7",
      ZELLIJ: "0",
      ZELLIJ_PANE_ID: "8",
      TERM_PROGRAM: "ghostty",
    }),
    "tmux",
  );
  assert.equal(
    resolveTerminalPreference("auto", {
      TMUX: "/tmp/tmux/default,1234,0",
      TMUX_PANE: "7",
      ZELLIJ: "0",
      ZELLIJ_PANE_ID: "8",
      TERM_PROGRAM: "ghostty",
    }),
    "zellij",
  );
  assert.equal(
    resolveTerminalPreference("auto", {
      ZELLIJ: "0",
      ZELLIJ_PANE_ID: "7",
      HERDR_ENV: "1",
      HERDR_PANE_ID: "w77:pE",
      TERM_PROGRAM: "ghostty",
    }),
    "zellij",
  );
  assert.equal(
    resolveTerminalPreference("auto", {
      HERDR_ENV: "1",
      HERDR_PANE_ID: "w77:pE",
      REX_BLOCK,
      TERM_PROGRAM: "ghostty",
    }),
    "herdr",
  );
  assert.equal(resolveTerminalPreference("auto", { REX_BLOCK, TERM_PROGRAM: "ghostty" }), "rex");
  assert.equal(resolveTerminalPreference("auto", { REX_BLOCK: "work", TERM_PROGRAM: "ghostty" }), "ghostty");
  assert.equal(
    resolveTerminalPreference("auto", {
      ZELLIJ: "0",
      ZELLIJ_PANE_ID: "terminal_8",
      TERM_PROGRAM: "ghostty",
    }),
    "ghostty",
  );
});

test("zmx is a strict override or a last automatic choice, not a split", () => {
  assert.equal(terminalPreferenceLabel(normalizeTerminal("zmx")), "zmx");
  assert.equal(isDetachedTerminal("zmx"), true);
  assert.equal(isDetachedTerminal("tmux"), false);
  assert.equal(resolveTerminalPreference("zmx", {}), "zmx");
  assert.equal(resolveTerminalPreference("auto", { ZMX_SESSION: "work-1" }), "zmx");
  assert.equal(resolveTerminalPreference("auto", { ZMX_SESSION: "work-1", TERM_PROGRAM: "ghostty" }), "ghostty");
  assert.equal(resolveTerminalPreference("zmx", { TMUX: "test", TMUX_PANE: "%1" }), "zmx");
  const id = ZMX_SESSION;
  assert.equal(zmxAttachCommand(id), `zmx attach ${id}`);
  assert.equal(zmxAttachCommand(`pre-${id}`), `env -u ZMX_SESSION_PREFIX zmx attach pre-${id}`);
  for (const unsafe of ["", "-option", "shell;pwd", `a\n${id}`, `${id} && pwd`]) {
    assert.throws(() => zmxAttachCommand(unsafe));
  }
});

test("terminal resolution keeps pinned preferences strict and rejects incomplete auto context", () => {
  assert.equal(resolveTerminalPreference("tmux", {}), "tmux");
  assert.equal(resolveTerminalPreference("rex", { TMUX: "session", TMUX_PANE: "%7" }), "rex");
  assert.equal(resolveTerminalPreference("ghostty", { TMUX: "stale" }), "ghostty");
  for (const environment of [
    {},
    { TMUX: "/tmp/tmux/default,1234,0" },
    { TMUX: "/tmp/tmux/default,1234,0", TMUX_PANE: "7" },
    { ZELLIJ: "0" },
    { ZELLIJ: "0", ZELLIJ_PANE_ID: "terminal_8" },
    { HERDR_ENV: "1" },
    { HERDR_ENV: "1", HERDR_PANE_ID: "%7" },
    { HERDR_ENV: "0", HERDR_PANE_ID: "w77:pE" },
    { TERM_PROGRAM: "Ghostty" },
    { ZMX_DIR: "/tmp/test" },
    { ZMX_SESSION: " " },
    { ZMX_SESSION: "." },
    { ZMX_SESSION: "../path" },
    { ZMX_SESSION: "invalid\nname" },
    { REX_BLOCK: "block:01a26092" },
  ]) {
    assert.throws(() => resolveTerminalPreference("auto", environment), /could not detect a supported terminal/u);
  }
});
