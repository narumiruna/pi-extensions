import assert from "node:assert/strict";
import { test } from "vitest";
import { completeGoalArguments, parseCommand } from "../src/command.js";

const structuredObjective = [
  `Don't  remove the "foo" value.`,
  "",
  "1. Check the list.",
  String.raw`  {"suffix": "Acceptance for \"algo cracked\""}`,
  "\t- Keep this indentation and --tokens 5k as text.",
].join("\r\n");

test.each([
  { prefix: "", kind: "start", tokenBudget: undefined },
  { prefix: "--tokens\t1.5k\n", kind: "start", tokenBudget: 1500 },
  { prefix: "edit\n", kind: "edit", tokenBudget: undefined },
  { prefix: "edit\t--tokens\n2m\n", kind: "edit", tokenBudget: 2_000_000 },
])("$kind preserves objective text after '$prefix'", ({ prefix, kind, tokenBudget }) => {
  assert.deepEqual(parseCommand(`  ${prefix} ${structuredObjective} \n`), {
    kind,
    objective: structuredObjective,
    tokenBudget,
  });
});

test.each(['"pause"', "'edit' the file", '"--tokens"', "edit: revise the scope", "--tokens-later 1k"])(
  "treats %s as literal objective text",
  (objective) => {
    assert.deepEqual(parseCommand(objective), { kind: "start", objective, tokenBudget: undefined });
  },
);

test.each([
  { args: "  \n", kind: "show" },
  { args: "\tstatus \n", kind: "show" },
  { args: " pause\n", kind: "pause" },
  { args: "resume", kind: "resume" },
  { args: "clear", kind: "clear" },
  { args: "stop", kind: "clear" },
])("keeps the management route '$args'", ({ args, kind }) => {
  assert.deepEqual(parseCommand(args), { kind });
});

test.each([
  ["status extra", "Usage: /goal status"],
  ["pause extra", "Usage: /goal pause"],
  ['pause ""', "Usage: /goal pause"],
  ["resume extra", "Usage: /goal resume"],
  ["clear extra", "Usage: /goal clear"],
  ["stop extra", "Usage: /goal clear"],
  ["edit", "Usage: /goal edit <goal_to_complete>"],
  ["--tokens", "Usage: /goal --tokens 100k <goal_to_complete>"],
  ["edit --tokens", "Usage: /goal edit --tokens 100k <goal_to_complete>"],
  ["--tokens 1k", "Usage: /goal <goal_to_complete>"],
  ["edit --tokens 1k", "Usage: /goal edit <goal_to_complete>"],
  ["--tokens 0 test", "Invalid token budget: 0"],
  ['--tokens "1k" test', 'Invalid token budget: "1k"'],
  ["edit --tokens nope test", "Invalid token budget: nope"],
])("rejects malformed command '%s'", (args, expected) => {
  assert.equal(parseCommand(args), expected);
});

test.each(["add", "prioritize", "drop-last", "skip", "push", "unshift", "pop", "shift"])(
  "%s starts an ordinary objective and has no command completion",
  (word) => {
    for (const objective of [word, `${word} docs`]) {
      assert.deepEqual(parseCommand(objective), { kind: "start", objective, tokenBudget: undefined });
    }
    assert.equal(completeGoalArguments(word), null);
    assert.ok(!completeGoalArguments("")?.some((completion) => completion.label === word));
  },
);

test("edit autocomplete exposes token budget for updated objective", () => {
  assert.deepEqual(completeGoalArguments("edit "), [
    {
      value: "edit --tokens ",
      label: "--tokens",
      description: "Set a token budget before the updated goal",
    },
  ]);
});
