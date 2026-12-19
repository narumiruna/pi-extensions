import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { prepareDiffReview } from "../src/engine/sync/diff-review-capture.js";
import { buildDiffReviewPreview, DIFF_REVIEW_FILE_BYTES } from "../src/engine/sync/diff-review-preview.js";
import { createDiffReviewStore, type PreparedDiffReview } from "../src/engine/sync/diff-review-store.js";
import { snapshot } from "./data-fixtures.js";

const preview = (local?: string, remote?: string) =>
  buildDiffReviewPreview({
    local: local === undefined ? undefined : Buffer.from(local),
    remote: remote === undefined ? undefined : Buffer.from(remote),
  });

test("file previews preserve exact Local-minus and Remote-plus lines without returning partial diffs", () => {
  assert.deepEqual(preview("old \r\nlast", "new \r\nlast\n"), {
    kind: "diff",
    content: "--- Local\n+++ Remote\n@@ -1,2 +1,2 @@\n-old \r\n-last\n\\ No newline at end of file\n+new \r\n+last\n",
  });
  assert.deepEqual(preview(undefined, "new\n"), {
    kind: "diff",
    content: "--- Local\n+++ Remote\n@@ -0,0 +1 @@\n+new\n",
  });
  for (const [result, expected] of [
    [preview(undefined, ""), /empty.*presence/u],
    [preview(undefined, "\0"), /binary/u],
    [preview(undefined, "a\rb"), /not supported UTF-8/u],
    [preview(undefined, "a".repeat(DIFF_REVIEW_FILE_BYTES + 1)), /limits/u],
    [preview("a\n".repeat(1_000), "b\n".repeat(1_000)), /limits/u],
    [preview(undefined, "a\n".repeat(1_999)), /limits/u],
  ] as const) {
    assert.equal(result.kind, "notice");
    assert.match(result.message, expected);
    assert.equal(Object.hasOwn(result, "content"), false);
  }
});

const file = (path: string, text: string) => ({ path, content: Buffer.from(text) });

test("a read-only comparison points to merge review only for differences with matching policies", () => {
  const local = snapshot([file("notes.txt", "local")]);
  const remote = snapshot([file("notes.txt", "remote")]);
  const differentFields = { ...remote, localFields: ["machine"] };
  for (const [other, selection, expected] of [
    [remote, "same", true],
    [local, "same", false],
    [remote, "different", false],
    [differentFields, "same", false],
    [undefined, "legacy", false],
  ] as const) {
    const result = prepareDiffReview(
      { local, remote: other, selectionState: { kind: selection }, hasMergeBaseline: true, lines: [], warnings: [] },
      async () => false,
    );
    assert.ok("prepared" in result);
    const lines = result.prepared.inventory.lines.join("\n");
    assert.match(lines, /Read-only/u);
    assert.equal(lines.includes("/sync → Sync…"), expected);
  }
});

test("classification keeps session and conflicting field policy contents out of retained rows", () => {
  const local = {
    ...snapshot([
      file("change.txt", "before"),
      file("only.txt", "local"),
      file("logs/event.JSONL", "private logs"),
      file("sessions/test.jsonl", "private session"),
      file("settings.json", '{"machine":"private value"}'),
    ]),
    localFields: ["machine"],
  };
  const remote = snapshot([file("change.txt", "after"), file("other.txt", "remote"), file("settings.json", "{}")]);
  const result = prepareDiffReview(
    { local, remote, hasMergeBaseline: false, lines: [], warnings: [] },
    async () => false,
  );
  assert.ok("prepared" in result);
  const { inventory, rows } = result.prepared;
  assert.deepEqual(
    inventory.files.map(({ path, status }) => [path, status]),
    [
      ["change.txt", "different"],
      ["logs/event.JSONL", "local-only"],
      ["only.txt", "local-only"],
      ["other.txt", "remote-only"],
      ["sessions/test.jsonl", "local-only"],
      ["settings.json", "different"],
    ],
  );
  for (const { id, path } of inventory.files) {
    const row = rows.get(id);
    assert.ok(row);
    if (path.toLowerCase().endsWith(".jsonl") || path === "settings.json") assert.ok("notice" in row);
  }
  assert.doesNotMatch(JSON.stringify(inventory), /before|after|private/u);
});

test("catalog and retained payload limits permit only a bounded summary", () => {
  const normal = file("one.txt", "private body");
  const assertLimited = (files: Parameters<typeof snapshot>[0], lines: string[] = []) => {
    const result = prepareDiffReview(
      { local: snapshot(files), hasMergeBaseline: false, lines, warnings: ["session risk"] },
      async () => false,
    );
    assert.ok("unavailable" in result);
    assert.match(result.unavailable.message, /Summary only.*Remote is empty.*session risk/su);
    assert.ok(Buffer.byteLength(JSON.stringify(result.unavailable)) <= 256 * 1024);
    assert.doesNotMatch(result.unavailable.message, /private body/u);
  };
  assertLimited([normal, file(`${"a/".repeat(64)}extra.txt`, "private body")]);
  assertLimited([normal, file(`${"é".repeat(2_100)}.txt`, "private body")]);
  assertLimited(Array.from({ length: 1_025 }, (_, i) => ({ ...normal, path: `${i}.txt` })));
  assertLimited(Array.from({ length: 160 }, (_, i) => ({ ...normal, path: `${i}-${"ø".repeat(1_500)}.txt` })));
  assertLimited(
    Array.from({ length: 129 }, (_, i) => ({ path: `${i}.txt`, content: Buffer.alloc(DIFF_REVIEW_FILE_BYTES) })),
  );
  assertLimited([normal], ["ø".repeat(256 * 1024)]);
});

function prepared(bytes: number, staleSetup: PreparedDiffReview["staleSetup"] = async () => false): PreparedDiffReview {
  return {
    bytes,
    staleSetup,
    inventory: { kind: "review", lines: [], files: [{ id: "one", path: "one", status: "local-only" }] },
    rows: new Map([["one", { local: Buffer.from("body\n"), remote: undefined }]]),
  };
}

test("expiry and owner cancellation release retained file rows and their memory budget", async (t) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const store = createDiffReviewStore({ totalBytes: 100, lifetime: 200 });
  const owner = new AbortController();
  t.onTestFinished(() => owner.abort());
  const first = prepared(50);
  const second = prepared(75);
  const active = store.retain(first, owner.signal);
  assert.ok(active);
  assert.equal(store.retain(second, owner.signal), undefined);
  assert.equal((await active.read("one")).kind, "diff");
  vi.advanceTimersByTime(201);
  assert.equal(first.rows.size, 0);
  assert.deepEqual(await active.read("one"), { kind: "stale" });
  assert.ok(store.retain(second, owner.signal));
  owner.abort();
  assert.equal(second.rows.size, 0);
});

test("reads release their slot on cancellation and never publish after the review owner closes", async () => {
  const store = createDiffReviewStore();
  const owner = new AbortController();
  const read = new AbortController();
  let gate = Promise.withResolvers<boolean>();
  const active = store.retain(
    prepared(100, () => gate.promise),
    owner.signal,
  );
  assert.ok(active);
  const first = active.read("one", read.signal);
  assert.equal((await active.read("one")).kind, "notice");
  read.abort();
  gate.resolve(false);
  await assert.rejects(first, { name: "AbortError" });
  assert.equal((await active.read("one")).kind, "diff");
  gate = Promise.withResolvers<boolean>();
  const last = active.read("one");
  owner.abort();
  gate.resolve(false);
  assert.deepEqual(await last, { kind: "stale" });
});
