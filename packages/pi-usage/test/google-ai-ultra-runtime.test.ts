import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CredentialStore } from "@earendil-works/pi-ai";
import { ModelRegistry, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { createMockContext } from "../../../test/support.js";
import { adapterForProvider, resolveUsageAuth } from "../src/query.js";

const provider = "google-ai-ultra";
const modelId = "gemini-4-neon";
const access = "synthetic-google-access";
const headers = { Authorization: "Bearer synthetic-override" };

for (const [name, config] of [
  ["login", {}],
  ["provider override", { headers }],
  ["model override", { modelOverrides: { [modelId]: { headers } } }],
] as const) {
  test(`Google AI Ultra usage verifies Pi's effective OAuth account: ${name}`, async () => {
    const grant = { type: "oauth" as const, access, refresh: "synthetic-refresh", expires: Date.now() + 3_600_000 };
    const credentials: CredentialStore = {
      read: async (id) => (id === provider ? grant : undefined),
      list: async () => [{ providerId: provider, type: "oauth" }],
      modify: async () => assert.fail("Unexpected refresh"),
      delete: async () => undefined,
    };
    const dir = await mkdtemp(join(tmpdir(), "pi-usage-google-"));
    let runtime: ModelRuntime | undefined;
    try {
      const modelsPath = join(dir, "models.json");
      await writeFile(modelsPath, JSON.stringify({ providers: name === "login" ? {} : { [provider]: config } }));
      runtime = await ModelRuntime.create({ credentials, modelsPath, allowModelNetwork: false });
      const modelRegistry = new ModelRegistry(runtime);
      assert.equal(modelRegistry.getError(), undefined);
      const model = modelRegistry.find(provider, modelId);
      assert.ok(model);
      const adapter = adapterForProvider(provider);
      assert.ok(adapter);
      assert.equal((await modelRegistry.getProviderAuth(provider))?.source, "OAuth");
      let inference: string | null | undefined;
      const fetch = async (_input: string | URL | Request, init?: RequestInit) => {
        inference = new Headers(init?.headers).get("authorization");
        return new Response("{}", { status: 400 });
      };
      await runtime
        .streamSimple(
          model,
          { messages: [{ role: "user", content: "test", timestamp: Date.now() }] },
          { fetch, maxTokens: 1 },
        )
        .result();
      const { ctx } = createMockContext({ model, modelRegistry });
      const resolve = () => resolveUsageAuth(ctx, adapter, undefined, () => grant);
      if (name === "login") {
        assert.equal(inference, `Bearer ${access}`);
        assert.deepEqual((await resolve())?.headers, { Authorization: inference });
      } else {
        assert.equal(inference, headers.Authorization);
        await assert.rejects(resolve(), /OAuth/u);
      }
    } finally {
      runtime?.dispose();
      await rm(dir, { recursive: true, force: true });
    }
  });
}
