import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { test, vi } from "vitest";
import { AccountStore, newAccountBinding } from "../packages/pi-accounts/src/account-store.js";
import childAuth from "../packages/pi-accounts/src/child-auth.js";
import { createChildReadinessProbe } from "../packages/pi-subagents/src/child-readiness-probe.js";
import { createMockContext, createMockPi } from "./support.js";

for (const change of ["refresh", "foreign overlay"]) {
  test(`Kimi readiness checks the owner after a ${change} between account checks`, async () => {
    const root = await mkdtemp(join(tmpdir(), "pi-readiness-kimi-"));
    vi.stubEnv("PI_CODING_AGENT_DIR", root);
    try {
      const provider = "kimi-coding";
      const runtime = await ModelRuntime.create({
        credentials: new InMemoryCredentialStore(),
        modelsPath: null,
        allowModelNetwork: false,
      });
      const registry = new ModelRegistry(runtime);
      const model = registry.getAll().find((candidate) => candidate.provider === provider);
      assert.ok(model);
      const mock = createMockPi();
      Object.assign(mock.pi, { getCommands: () => [] });
      const { ctx } = createMockContext({ cwd: root, modelRegistry: registry, model, isProjectTrusted: () => true });
      const store = new AccountStore();
      const work = newAccountBinding({
        type: "oauth",
        access: "fake-a",
        refresh: "fake-refresh",
        expires: Date.now() + 3_600_000,
      });
      assert.equal(work.type, "oauth");
      await store.updateProvider(provider, () => ({ accounts: { work } }));
      const frames: string[] = [];
      const emit = async (event: string) => {
        for (const handler of mock.events.get(event) ?? []) await handler({}, ctx);
      };
      childAuth(mock.pi);
      createChildReadinessProbe(
        {
          fd: 4,
          expectedTools: [],
          selection: {
            provider,
            model: model.id,
            thinkingLevel: "off",
            account: { version: 1, name: "work", bindingId: work.bindingId },
          },
        },
        (_fd, frame) => frames.push(frame),
        () => {},
      )(mock.pi);
      const available = registry.getAvailableOfType.bind(registry);
      let calls = 0;
      Object.assign(registry, {
        getAvailableOfType: async () => {
          const result = await available("chat", provider);
          if (++calls === 1) {
            if (change === "refresh")
              await store.updateProvider(provider, () => ({ accounts: { work: { ...work, access: "fake-b" } } }));
            else registry.registerProvider(provider, { name: "foreign" });
          }
          return result;
        },
      });
      try {
        await emit("session_start");
        await emit("resources_discover");
        assert.equal(frames.length, 1);
        assert.equal(JSON.parse(frames[0]).ok, change === "refresh", frames[0]);
        if (change === "refresh") {
          assert.ok(calls >= 2);
          assert.equal(registry.getRegisteredProviderConfig(provider)?.headers?.Authorization, "Bearer fake-b");
        }
      } finally {
        await emit("session_shutdown");
        runtime.dispose();
      }
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });
}
