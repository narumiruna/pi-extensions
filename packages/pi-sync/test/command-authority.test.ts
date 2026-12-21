import assert from "node:assert/strict";
import { expectTypeOf, test } from "vitest";
import { parseOptions } from "../src/commands/command.js";
import type { CommandOptions } from "../src/commands/command-types.js";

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
