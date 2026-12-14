import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "vitest";
import { runtimePaths } from "../src/runtime/identity.js";
import { createSessionPresence, sessionPresenceReader } from "../src/runtime/session-presence.js";
import { withTempHome } from "./helpers.js";

test("same-process sessions are not peers but active and transitioning paths remain protected", () =>
  withTempHome(async (root) => {
    await fs.mkdir(root, { recursive: true });
    const { directory } = await runtimePaths(root);
    const file = path.join(root, "active.jsonl");
    const pending = path.join(root, "pending");
    try {
      const session = await createSessionPresence(root);
      await session.publish([file], pending);
      const reader = sessionPresenceReader(root);
      assert.equal(await reader.hasOtherProcess(), false);
      await reader.requireExclusiveWriter();
      let writes = 0;
      for (const target of [file, path.join(pending, "next.jsonl")])
        await assert.rejects(
          reader.protect(
            [target],
            async () => writes++,
            () => {},
          ),
          /session transition/,
        );
      assert.equal(writes, 0);
      await reader.protect(
        [path.join(root, "other.jsonl")],
        async () => writes++,
        () => {},
      );
      assert.equal(writes, 1);

      const name = (await fs.readdir(directory)).find((name) => name.startsWith("presence-"));
      assert.ok(name);
      const record = path.join(directory, name);
      const value = JSON.parse(await fs.readFile(record, "utf8"));
      value.birth = "00000000-0000-0000-0000-000000000000:1.1:0";
      await fs.writeFile(record, JSON.stringify(value));
      await assert.rejects(reader.hasOtherProcess(), /Cannot verify/);
      await assert.rejects(
        reader.protect(
          [file],
          async () => writes++,
          () => {},
        ),
        /Cannot verify/,
      );
      assert.equal(writes, 1);
      assert.deepEqual(JSON.parse(await fs.readFile(record, "utf8")), value);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }));
