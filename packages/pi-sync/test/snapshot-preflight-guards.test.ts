import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { configureEngineHost, engineHost } from "../src/engine/host.js";
import { applySnapshot, preflightSnapshotMutations } from "../src/engine/snapshot/snapshot-apply.js";
import { applyMergedSnapshot } from "../src/engine/sync/merge-apply.js";
import { captureMutationOwner } from "../src/engine/sync/sync-local.js";
import { snapshot, withTempHome } from "./helpers.js";

type Boundary = "lstat" | "mkdir" | "fsync";
function invalidateAt(root: string, boundary: Boundary, invalidate: () => void) {
  const prefix = path.join(root, "prompts");
  let fired = false;
  const fire = () => {
    if (!fired) {
      fired = true;
      invalidate();
    }
  };
  const restores: (() => void)[] = [];
  if (boundary === "lstat") {
    const original = fs.lstat.bind(fs);
    const spy = vi.spyOn(fs, "lstat").mockImplementation(async (...args) => {
      try {
        return await original(...args);
      } finally {
        if (args[0] === prefix) fire();
      }
    });
    restores.push(() => spy.mockRestore());
  } else if (boundary === "mkdir") {
    const original = fs.mkdir.bind(fs);
    const spy = vi.spyOn(fs, "mkdir").mockImplementation(async (...args) => {
      const result = await original(...args);
      if (args[0] === prefix) fire();
      return result;
    });
    restores.push(() => spy.mockRestore());
  } else {
    const original = fs.open.bind(fs);
    const spy = vi.spyOn(fs, "open").mockImplementation(async (...args) => {
      const handle = await original(...args);
      if (args[0] === root && args[1] === "r") {
        const sync = handle.sync.bind(handle);
        const syncSpy = vi.spyOn(handle, "sync").mockImplementation(async () => {
          await sync();
          if (existsSync(prefix)) fire();
        });
        restores.push(() => syncSpy.mockRestore());
      }
      return handle;
    });
    restores.push(() => spy.mockRestore());
  }
  return {
    fired: () => fired,
    restore: () => {
      for (const restore of restores.reverse()) restore();
    },
  };
}

function planFor(root: string) {
  return {
    deletes: [],
    writes: ["prompts/first/deep/a.md", "prompts/second/b.md"].map((relative) => ({
      target: path.join(root, relative),
      content: Buffer.from("remote bytes"),
    })),
  };
}

for (const guard of ["abort", "owner"] as const)
  test(`read-only preflight stops ${guard} after lstat`, async () =>
    withTempHome(async (root) => {
      await fs.mkdir(root, { recursive: true });
      const controller = new AbortController();
      let current = true;
      const hook = invalidateAt(root, "lstat", () => {
        current = false;
        if (guard === "abort") controller.abort();
      });
      const validateMutation = () => {
        if (guard === "owner" && !current) throw new Error("test owner replaced");
      };
      try {
        await assert.rejects(
          preflightSnapshotMutations(root, planFor(root), undefined, { signal: controller.signal, validateMutation }),
          guard === "abort" ? /abort/i : /owner replaced/,
        );
        assert.equal(hook.fired(), true);
        await assert.rejects(fs.access(path.join(root, "prompts")), { code: "ENOENT" });
      } finally {
        hook.restore();
      }
    }));

test("successful preflight leaves missing parent creation for the write phase", async () =>
  withTempHome(async (root) => {
    await fs.mkdir(root, { recursive: true });
    await preflightSnapshotMutations(root, planFor(root));
    await assert.rejects(fs.access(path.join(root, "prompts")), { code: "ENOENT" });
  }));

test("pre-aborted preflight performs no filesystem lookup or directory creation", async () =>
  withTempHome(async (root) => {
    await fs.mkdir(root, { recursive: true });
    const controller = new AbortController();
    controller.abort();
    const lstat = vi.spyOn(fs, "lstat");
    const mkdir = vi.spyOn(fs, "mkdir");
    try {
      await assert.rejects(
        preflightSnapshotMutations(root, planFor(root), undefined, { signal: controller.signal }),
        /abort/i,
      );
      assert.equal(lstat.mock.calls.length, 0);
      assert.equal(mkdir.mock.calls.length, 0);
    } finally {
      lstat.mockRestore();
      mkdir.mockRestore();
    }
  }));

test("an ENOENT-shaped abort reason is never treated as a missing directory", async () =>
  withTempHome(async (root) => {
    await fs.mkdir(root, { recursive: true });
    const controller = new AbortController();
    const reason = Object.assign(new Error("cancelled marker"), { code: "ENOENT" });
    const hook = invalidateAt(root, "lstat", () => controller.abort(reason));
    try {
      await assert.rejects(
        preflightSnapshotMutations(root, planFor(root), undefined, { signal: controller.signal }),
        reason,
      );
      await assert.rejects(fs.access(path.join(root, "prompts")), { code: "ENOENT" });
    } finally {
      hook.restore();
    }
  }));

test("delete-parent lookup revalidates ownership before any later write preflight", async () =>
  withTempHome(async (root) => {
    await fs.mkdir(path.join(root, "prompts"), { recursive: true });
    let current = true;
    const hook = invalidateAt(root, "lstat", () => {
      current = false;
    });
    try {
      await assert.rejects(
        preflightSnapshotMutations(
          root,
          {
            ...planFor(root),
            deletes: [path.join(root, "prompts/gone/file.md")],
          },
          undefined,
          {
            validateMutation: () => {
              if (!current) throw new Error("owner replaced");
            },
          },
        ),
        /owner replaced/,
      );
      await assert.rejects(fs.access(path.join(root, "prompts/first")), { code: "ENOENT" });
    } finally {
      hook.restore();
    }
  }));

test("guarded preflight still defers descendants of a file ancestor scheduled for deletion", async () =>
  withTempHome(async (root) => {
    await fs.mkdir(root, { recursive: true });
    const ancestor = path.join(root, "prompts");
    await fs.writeFile(ancestor, "before file");
    const validate = vi.fn();
    await preflightSnapshotMutations(root, { ...planFor(root), deletes: [ancestor] }, undefined, {
      validateMutation: validate,
    });
    assert.ok(validate.mock.calls.length > 0);
    assert.equal(await fs.readFile(ancestor, "utf8"), "before file");
    await assert.rejects(fs.access(path.join(ancestor, "first")), { code: "ENOTDIR" });
  }));

for (const operation of ["delete", "replace"] as const) {
  test(`merge cannot ${operation} after authorization changes during presence admission`, () =>
    withTempHome(async (root) => {
      await fs.mkdir(root, { recursive: true });
      const target = path.join(root, "AGENTS.md");
      const original = { path: "AGENTS.md", content: Buffer.from("before") };
      await fs.writeFile(target, original.content);
      const before = snapshot([original]);
      const after = snapshot(operation === "delete" ? [] : [{ ...original, content: Buffer.from("after") }]);
      const host = engineHost();
      let authorized = true;
      configureEngineHost({
        ...host,
        async protectSessionWrite(targets, action) {
          if (
            targets.includes(target) &&
            (operation === "delete" || (await fs.readdir(root)).some((name) => name.endsWith(".apply")))
          )
            authorized = false;
          return action();
        },
      });
      try {
        await assert.rejects(
          applyMergedSnapshot(before, after, new Set(), { include: ["AGENTS.md"] }, async () => {
            if (!authorized) throw new Error("test: sync setup changed during protection admission");
          }),
          /setup changed during protection admission/u,
        );
        assert.equal(await fs.readFile(target, "utf8"), "before");
      } finally {
        configureEngineHost(host);
      }
    }));
}

for (const caller of ["merged", "directional"] as const)
  for (const guard of ["abort", "replacement"] as const)
    for (const boundary of ["mkdir", "fsync"] as const)
      test.skipIf(boundary === "fsync" && process.platform === "win32")(
        `${caller} apply enforces ${guard} after directory ${boundary}`,
        async () =>
          withTempHome(async (root) => {
            await fs.mkdir(root, { recursive: true });
            const ctx = createMockContext().ctx as ExtensionContext;
            const controller = new AbortController();
            const validateMutation = captureMutationOwner(ctx, controller.signal);
            const hook = invalidateAt(root, boundary, () => {
              if (guard === "abort") controller.abort();
              else Object.assign(ctx, { sessionManager: (createMockContext().ctx as ExtensionContext).sessionManager });
            });
            const after = snapshot([
              { path: "prompts/first/deep/a.md", content: Buffer.from("remote bytes") },
              { path: "prompts/second/b.md", content: Buffer.from("remote bytes") },
            ]);
            const options = { include: ["prompts"], signal: controller.signal, validateMutation };
            try {
              const applied =
                caller === "merged"
                  ? applyMergedSnapshot(snapshot([]), after, new Set(), options, async () => validateMutation())
                  : applySnapshot(after, new Set(), options);
              if (caller === "directional") {
                if (guard === "abort") {
                  await assert.rejects(applied, /apply cancelled; guarded transaction evidence retained/u);
                } else {
                  await assert.rejects(applied, (error: unknown) => {
                    assert.ok(error instanceof AggregateError);
                    assert.match(error.message, /guarded recovery requires review/u);
                    assert.equal(error.errors.length, 2);
                    for (const failure of error.errors) assert.match(failure.message, /Session changed/u);
                    return true;
                  });
                }
                const transactions = path.join(root, "pi-sync", "transactions");
                const pending = await fs.readdir(transactions);
                assert.equal(pending.length, 1);
                await fs.access(path.join(transactions, pending[0], "journal.json"));
              } else await assert.rejects(applied, guard === "abort" ? /abort/i : /Session changed/);
              assert.equal(hook.fired(), true);
              await fs.access(path.join(root, "prompts"));
              await assert.rejects(fs.access(path.join(root, "prompts/first")), { code: "ENOENT" });
              await assert.rejects(fs.access(path.join(root, "prompts/second")), { code: "ENOENT" });
            } finally {
              hook.restore();
            }
          }),
      );
