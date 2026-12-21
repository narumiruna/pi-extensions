import assert from "node:assert/strict";
import { test } from "vitest";
import { validatedMergeCollisions } from "../src/engine/policy/merge-files.js";
import { assertPortableSnapshot } from "../src/engine/policy/portable-snapshot.js";
import { selectionForSnapshot } from "../src/engine/policy/selection.js";
import { snapshot } from "./data-fixtures.js";

test("merge validation reports every portable alias and nested path without rewriting input", () => {
  const paths = ["prompts/Café.md", "PROMPTS/cafe\u0301.md", "prompts/CAFÉ.md/child.md", "prompts/Café.md2"];
  const { files } = snapshot(paths.map((path) => ({ path, content: Buffer.from("a") })));
  const before = structuredClone(files);
  assert.deepEqual(validatedMergeCollisions(files, "linux"), new Set(paths.slice(0, 3)));
  assert.deepEqual(files, before);
});

test("merge validation checks native path rules without consulting the current operating system", () => {
  const { files } = snapshot([{ path: "prompts/CON.md", content: Buffer.from("a") }]);
  assert.equal(validatedMergeCollisions(files, "linux").size, 0);
  assert.throws(() => validatedMergeCollisions(files, "win32"), /Unsafe merge path/);
});

test("portable validation inspects settings only after validating the selection, paths and bounds", () => {
  const settings = Buffer.from('{"machine":"private"}');
  const image = {
    ...snapshot([
      { path: "settings.json", content: settings },
      { path: "notes/settings.json", content: Buffer.from("not settings") },
    ]),
    version: 5,
    selection: selectionForSnapshot([], [], { scope: "agent-directory" }),
    localFields: ["machine"],
  };
  const before = structuredClone(image);
  const parsed: Buffer[] = [];
  const fields = (content: Buffer) => {
    parsed.push(content);
    return new Map([["machine", "private"]]);
  };
  const excluded = selectionForSnapshot([], ["notes"], { scope: "agent-directory" });
  assert.throws(() => assertPortableSnapshot({ ...image, version: 4 }, fields), /policy requires snapshot version/);
  assert.throws(() => assertPortableSnapshot({ ...image, selection: excluded }, fields), /excluded or unsafe/);
  const files = image.files.map((file) => ({ ...file, contentBase64: "!!!!" }));
  assert.throws(() => assertPortableSnapshot({ ...image, files }, fields), /Invalid base64/);
  assertPortableSnapshot({ ...image, localFields: [] }, fields);
  assert.deepEqual(parsed, []);
  assert.throws(() => assertPortableSnapshot(image, fields), /retains excluded fields/);
  assert.deepEqual(parsed, [settings]);
  assert.deepEqual(image, before);
});
