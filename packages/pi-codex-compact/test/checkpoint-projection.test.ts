import assert from "node:assert/strict";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  buildContextEntries,
  buildSessionContext,
  type SessionEntry,
  sessionEntryToContextMessages,
} from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import {
  createCheckpointDetails,
  fallbackSummary,
  latestCheckpoint,
  projectCheckpointContext,
} from "../src/checkpoint.js";
import {
  asyncCheckpointCut,
  projectedKeptMessages,
  projectSessionCheckpointContext,
} from "../src/checkpoint-projection.js";

function user(id: string, time: number): SessionEntry {
  return {
    type: "message",
    id,
    parentId: null,
    timestamp: new Date(time).toISOString(),
    message: { role: "user", content: id, timestamp: time },
  };
}
function chain(entries: SessionEntry[]): SessionEntry[] {
  return entries.map((entry, index) => ({ ...entry, parentId: index ? entries[index - 1].id : null }));
}
function compact(
  id: string,
  kept: AgentMessage[],
  firstKeptEntryId = "first",
  compactedThroughEntryId?: string,
): SessionEntry {
  const details = createCheckpointDetails({
    provider: "openai-codex",
    api: "openai-codex-responses",
    profile: "codex-responses-v1",
    modelId: "fixture-model",
    protocol: "remote-v2",
    replacementHistory: [{ type: "compaction", encrypted_content: "synthetic-opaque" }],
    keptMessages: kept,
    compactedThroughEntryId,
    checkpointId: `checkpoint-${id}`,
  });
  return {
    type: "compaction",
    id,
    parentId: null,
    timestamp: new Date(100).toISOString(),
    summary: fallbackSummary(details.checkpointId),
    firstKeptEntryId,
    tokensBefore: 100,
    details,
  };
}
function edit(id: string, targetId: string, replacement: { content: string } | null): SessionEntry {
  return { type: "context_edit", id, parentId: null, timestamp: new Date(50).toISOString(), targetId, replacement };
}

for (const legacy of [true, false]) {
  for (const replacement of [null, { content: "edited before compaction" }]) {
    test(`projects ${legacy ? "legacy raw" : "canonical"} checkpoint with preexisting ${replacement ? "replacement" : "omission"}`, () => {
      const before = chain([user("first", 1), user("second", 2), edit("edit", "first", replacement)]);
      const kept = legacy
        ? buildContextEntries(before, "edit").flatMap(sessionEntryToContextMessages)
        : projectedKeptMessages(before, "edit", "first");
      const entries = chain([...before, compact("active", kept), user("later", 200)]);
      const checkpoint = latestCheckpoint(entries);
      assert.ok(checkpoint);
      const messages = buildSessionContext(entries).messages;
      if (legacy)
        assert.equal(projectCheckpointContext(messages, checkpoint.details, checkpoint.entry.summary), undefined);
      const projected = projectSessionCheckpointContext(messages, entries, checkpoint);
      assert.ok(projected);
      assert.equal(projected.length, 2);
      const lastEntry = entries.at(-1);
      assert.ok(lastEntry);
      assert.deepEqual(projected[1], sessionEntryToContextMessages(lastEntry)[0]);
      // An ordinary appended turn preserves the exact model-visible prefix.
      const next = chain([...entries, user("next", 201)]);
      assert.deepEqual(
        projectSessionCheckpointContext(buildSessionContext(next).messages, next, checkpoint)?.slice(0, 2),
        projected,
      );
      assert.equal(projectSessionCheckpointContext(projected, entries, checkpoint), undefined);
    });
  }
}

test("verifies nested legacy checkpoints when older summaries disappear from Pi context", () => {
  const first = user("first", 1);
  const initial = chain([first, compact("older", sessionEntryToContextMessages(first)), user("second", 2)]);
  const before = chain([
    ...initial,
    compact("middle", projectedKeptMessages(initial, "second", "first")),
    user("third", 3),
  ]);
  const raw = buildContextEntries(before, "third");
  const index = raw.findIndex((entry) => entry.id === "first");
  const entries = chain([
    ...before,
    compact("active", raw.slice(index).flatMap(sessionEntryToContextMessages)),
    user("later", 200),
  ]);
  const checkpoint = latestCheckpoint(entries);
  assert.ok(checkpoint);
  const messages = buildSessionContext(entries).messages;
  assert.equal(projectCheckpointContext(messages, checkpoint.details, checkpoint.entry.summary), undefined);
  assert.equal(projectSessionCheckpointContext(messages, entries, checkpoint)?.length, 2);
  assert.deepEqual(
    projectedKeptMessages(entries, "later", "first").map((message) => message.role),
    ["user", "user", "user", "user"],
  );
});

test("does not guess missing snapshots, mutated retained content, or post-checkpoint edits", () => {
  const first = user("first", 1);
  const entries = chain([first, compact("active", sessionEntryToContextMessages(first)), user("later", 200)]);
  const checkpoint = latestCheckpoint(entries);
  assert.ok(checkpoint);
  for (const replacement of [null, { content: "edited after compaction" }]) {
    const edited = chain([...entries, edit("late-edit", "first", replacement)]);
    assert.equal(projectSessionCheckpointContext(buildSessionContext(edited).messages, edited, checkpoint), undefined);
  }
  assert.equal(
    projectSessionCheckpointContext(buildSessionContext(entries).messages, entries.slice(1), checkpoint),
    undefined,
  );
  const mutated = chain([user("mutated", 1), ...entries.slice(1)]);
  assert.equal(projectSessionCheckpointContext(buildSessionContext(entries).messages, mutated, checkpoint), undefined);
});

function replay(branch: SessionEntry[], messages = buildSessionContext(branch).messages) {
  const checkpoint = latestCheckpoint(branch);
  assert.ok(checkpoint);
  return projectSessionCheckpointContext(messages, branch, checkpoint);
}

test("an unchanged or metadata-only tail uses v3; a longer visible tail moves the cut past metadata", () => {
  const first = user("first", 1);
  const note: SessionEntry = {
    type: "custom",
    id: "note",
    parentId: "first",
    timestamp: first.timestamp,
    customType: "local",
  };
  const expected = { firstKeptEntryId: "first", keptMessages: sessionEntryToContextMessages(first) };
  assert.deepEqual(asyncCheckpointCut([first], "first", "first"), expected);
  assert.deepEqual(asyncCheckpointCut([first, note], "first", "first"), expected);
  const branch = chain([first, note, user("suffix", 2), user("later", 3)]);
  assert.deepEqual(asyncCheckpointCut(branch, "later", "first"), {
    firstKeptEntryId: "suffix",
    keptMessages: [],
    compactedThroughEntryId: "first",
  });
  assert.deepEqual(asyncCheckpointCut(branch, "note", "first"), {
    firstKeptEntryId: "note",
    keptMessages: [],
    compactedThroughEntryId: "first",
  });
  assert.equal(asyncCheckpointCut(branch, "missing", "first"), undefined);
  assert.equal(asyncCheckpointCut(branch, "first", "missing"), undefined);
  assert.equal(asyncCheckpointCut([...branch, user("fork", 4)], "first", "first"), undefined);
  assert.equal(asyncCheckpointCut(chain([...branch, first]), "first", "first"), undefined);
});

test("v4 uses finalized edited messages across older checkpoints, never the legacy raw fallback", () => {
  const first = user("first", 1);
  const second = user("second", 2);
  const before = chain([
    first,
    edit("edited", "first", { content: "corrected" }),
    compact("older", [], "first"),
    second,
    user("suffix", 3),
  ]);
  const cut = asyncCheckpointCut(before, "first", "second");
  assert.ok(cut);
  assert.deepEqual(cut.keptMessages, [
    { role: "user", content: "corrected", timestamp: 1 },
    ...sessionEntryToContextMessages(second),
  ]);
  const active = compact("active", cut.keptMessages, cut.firstKeptEntryId, cut.compactedThroughEntryId);
  const branch = chain([...before, active]);
  assert.deepEqual(replay(branch)?.slice(1), sessionEntryToContextMessages(before[4]));
  const raw = buildContextEntries(before, "second").slice(1).flatMap(sessionEntryToContextMessages);
  assert.equal(replay(chain([...before, compact("raw", raw, "first", "second")])), undefined);
  const next = chain([...branch, user("next", 4)]);
  const nested = asyncCheckpointCut(next, "first", "active");
  assert.ok(nested);
  assert.deepEqual(nested.keptMessages, [...cut.keptMessages, ...sessionEntryToContextMessages(before[4])]);
  const nestedBranch = chain([...next, compact("nested", nested.keptMessages, "first", "active")]);
  assert.deepEqual(replay(nestedBranch)?.slice(1), sessionEntryToContextMessages(user("next", 4)));
});

test("v4 edits cannot consume an identical suffix in place of an omitted covered entry", () => {
  const first = user("first", 1);
  const twin = { ...first, id: "twin" };
  const kept = sessionEntryToContextMessages(first);
  const branch = chain([first, twin, compact("active", kept, "first", "first")]);
  assert.deepEqual(replay(branch)?.slice(1), kept);
  for (const replacement of [null, { content: "changed" }]) {
    assert.equal(replay(chain([...branch, edit("late", "first", replacement)])), undefined);
  }
  const editedSuffix = chain([...branch, edit("late", "twin", { content: "changed" })]);
  assert.deepEqual(replay(editedSuffix)?.slice(1), [{ role: "user", content: "changed", timestamp: 1 }]);
  const fork = chain([first, user("fork", 2)]);
  assert.equal(latestCheckpoint(fork), undefined);
  const checkpoint = latestCheckpoint(branch);
  assert.ok(checkpoint);
  assert.equal(projectSessionCheckpointContext(buildSessionContext(branch).messages, fork, checkpoint), undefined);
});

test("v4 rejects forged boundaries, changed coverage, and suffixes missing from the current context", () => {
  const first = user("first", 1);
  const second = user("second", 2);
  const suffix = user("suffix", 3);
  const last = user("last", 4);
  const before = chain([first, second, suffix, last]);
  const kept = sessionEntryToContextMessages(second);
  const active = compact("active", kept, "second", "second");
  const valid = chain([...before, active, user("later", 5)]);
  const messages = buildSessionContext(valid).messages;
  assert.deepEqual(replay(valid)?.slice(1), messages.slice(2));
  assert.equal(replay(valid, [...messages.slice(0, 2), ...messages.slice(3)]), undefined);
  for (const through of ["unknown", "first", "suffix", "last", "active", "later"]) {
    const entries = chain([...before, compact("active", kept, "second", through), user("later", 5)]);
    assert.equal(replay(entries), undefined, through);
  }
  for (const invalid of [
    compact("wrong-cut", [], "last", "second"),
    compact("missing-cut", [], "missing", "second"),
    compact("self", [], "self", "second"),
    compact("too-short", [], "second", "second"),
    compact("too-long", [...kept, ...sessionEntryToContextMessages(suffix)], "second", "second"),
    compact("different", sessionEntryToContextMessages(first), "second", "second"),
  ])
    assert.equal(replay(chain([...before, invalid])), undefined, invalid.id);
  const system: SessionEntry = {
    ...user("system", 3),
    type: "message",
    message: { role: "system", content: "new tools", timestamp: 3 },
  };
  for (const append of [system, edit("edit", "first", null), compact("intervening", kept, "second")]) {
    const changed = chain([first, second, append, suffix, last]);
    assert.equal(asyncCheckpointCut(changed, "second", "second"), undefined);
    assert.equal(replay(chain([...changed, active])), undefined);
  }
});
