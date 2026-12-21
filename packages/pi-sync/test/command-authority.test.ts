import assert from "node:assert/strict";
import { expectTypeOf, test } from "vitest";
import { parseOptions } from "../src/commands/command.js";
import { parseOptions as parseCompatibilityOptions } from "../src/sync.js";
import type { CommandOptions } from "../src/types.js";

test("the compatibility entry lets callers set execution options after parsing", () => {
  const options = parseCompatibilityOptions([]);
  expectTypeOf(options).toEqualTypeOf<CommandOptions>();
  const { signal } = new AbortController();
  options.reload = false;
  options.signal = signal;
  assert.deepEqual(options, { ...parseOptions([]), reload: false, signal });
});

test("parsed arguments cannot carry execution authority", () => {
  const options = parseOptions(["--setup", "home", "--yes"]);
  expectTypeOf(options.auto).toEqualTypeOf<false>();
  expectTypeOf(options).toExtend<CommandOptions>();
  expectTypeOf<keyof typeof options>().toEqualTypeOf<
    "setup" | "args" | "force" | "yes" | "stale" | "silent" | "auto" | "reload"
  >();
  assert.equal(options.auto, false);
  for (const flag of [
    "auto",
    "background",
    "automaticAction",
    "automaticFingerprint",
    "startupRetry",
    "signal",
    "recoveryOnly",
    "onCommit",
    "directionalAction",
    "publicationReviewFingerprint",
    "noteDebugOutcome",
    "startupTimings",
    "agentRetryRefusal",
    "agentAcceptance",
  ]) {
    assert.throws(() => parseOptions(["--yes", `--${flag}`]), /Unknown sync option/u);
  }
});
