import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { runtimePaths } from "../src/runtime/identity.js";
import { createSessionPresence, sessionPresenceReader } from "../src/runtime/session-presence.js";
import sync from "../src/sync-extension.js";
import { withTempHome } from "./helpers.js";

for (const type of ["session_before_switch", "session_before_fork"] as const)
  test(`an unverified peer does not block registration or ${type}`, () =>
    withTempHome(async (root) => {
      await fs.mkdir(root, { recursive: true });
      const { directory } = await runtimePaths(root);
      const file = path.join(root, "peer.jsonl");
      const target = path.join(root, "next.jsonl");
      const mock = createMockPi();
      const { ctx, notifications } = createMockContext({ mode: "rpc" });
      try {
        const peer = await createSessionPresence(root);
        await peer.publish([file], path.join(root, "pending"));
        const [name] = await fs.readdir(directory);
        const record = path.join(directory, name);
        const value = JSON.parse(await fs.readFile(record, "utf8"));
        value.birth = "00000000-0000-0000-0000-000000000000:1.1:0";
        await fs.writeFile(record, JSON.stringify(value));

        sync(mock.pi);
        await mock.events.get("session_start")?.[0]?.({ reason: "startup" }, ctx);
        const result = await mock.events.get(type)?.[0]?.({ type, targetSessionFile: target }, ctx);
        assert.equal(result, undefined);
        assert.deepEqual(notifications, []);
        const reader = sessionPresenceReader(root);
        assert.deepEqual((await reader.files()).sort(), [file, target].sort());
        await assert.rejects(reader.hasOtherProcess(), /Cannot verify/);
        assert.deepEqual(JSON.parse(await fs.readFile(record, "utf8")), value);
      } finally {
        await mock.events.get("session_shutdown")?.[0]?.({ reason: "reload" }, ctx);
        await fs.rm(directory, { recursive: true, force: true });
      }
    }));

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
      let writes = 0;
      for (const target of [file, root, path.join(file, "child"), pending, path.join(pending, "next.jsonl")]) {
        await assert.rejects(reader.check([target]), /session transition/);
        await assert.rejects(
          reader.protect(
            [target],
            async () => writes++,
            () => {},
          ),
          /session transition/,
        );
      }
      assert.equal(writes, 0);
      const other = sessionPresenceReader(root);
      const unrelated = path.join(root, "other.jsonl");
      await other.check([unrelated]);
      await reader.protect(
        [unrelated],
        async () => {
          await assert.rejects(other.check([unrelated]), /Cannot verify/);
          writes++;
        },
        () => {},
      );
      await other.check([unrelated]);
      assert.equal(writes, 1);

      const name = (await fs.readdir(directory)).find((name) => name.startsWith("presence-"));
      assert.ok(name);
      const record = path.join(directory, name);
      const value = JSON.parse(await fs.readFile(record, "utf8"));
      value.birth = "00000000-0000-0000-0000-000000000000:1.1:0";
      await fs.writeFile(record, JSON.stringify(value));
      await assert.rejects(reader.hasOtherProcess(), /Cannot verify/);
      await assert.rejects(reader.check([path.join(root, "other.jsonl")]), /Cannot verify/);
      await assert.rejects(
        reader.protect(
          [path.join(root, "other.jsonl")],
          async () => writes++,
          () => {},
        ),
        /Cannot verify/,
      );
      assert.equal(writes, 1);
      assert.deepEqual(JSON.parse(await fs.readFile(record, "utf8")), value);

      value.birth = "invalid";
      await fs.writeFile(record, JSON.stringify(value));
      await assert.rejects(createSessionPresence(root), /Cannot verify/);
      await assert.rejects(reader.files(), /Cannot verify/);
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  }));
