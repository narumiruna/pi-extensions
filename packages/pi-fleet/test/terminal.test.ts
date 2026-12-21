import assert from "node:assert/strict";
import { test } from "vitest";
import { HerdrLaunchError } from "../src/herdr.js";
import { createTerminalLaunchError, isTerminalLaunchError } from "../src/launch-runtime.js";
import { RexLaunchError } from "../src/rex.js";
import {
  isDetachedTerminal,
  normalizeTerminal,
  resolveTerminalPreference,
  terminalPreferenceLabel,
  zmxAttachCommand,
} from "../src/terminal.js";
import { ZellijLaunchError } from "../src/zellij.js";

const REX_BLOCK = "block:01a26092-9619-7429-b992-b147bf7623a5";

test("terminal helpers normalize, label, and classify terminal values", () => {
  assert.equal(normalizeTerminal("zellij"), "zellij");
  assert.equal(normalizeTerminal("herdr"), "herdr");
  assert.equal(terminalPreferenceLabel("herdr"), "Herdr");
  assert.equal(normalizeTerminal("rex"), "rex");
  assert.equal(terminalPreferenceLabel("rex"), "Rex");
  assert.equal(terminalPreferenceLabel("auto"), "Automatic");
  assert.equal(terminalPreferenceLabel("ghostty"), "Ghostty");
  assert.equal(isTerminalLaunchError(new ZellijLaunchError("partial", true, "terminal_7")), true);
  assert.ok(createTerminalLaunchError("zellij", "failed", true, "terminal_8") instanceof ZellijLaunchError);
  assert.equal(isTerminalLaunchError(new HerdrLaunchError("partial", true, "w7C:p9")), true);
  assert.ok(createTerminalLaunchError("herdr", "failed", true, "w7C:pa") instanceof HerdrLaunchError);
  const rexError = createTerminalLaunchError("rex", "failed", true, REX_BLOCK);
  assert.ok(rexError instanceof RexLaunchError);
  assert.ok(isTerminalLaunchError(rexError));
});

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
  const id = "pifleet-0123456789abcdef01234567";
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
