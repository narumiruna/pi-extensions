import assert from "node:assert/strict";
import { test } from "vitest";
import { RuntimeProviderOverlay, readProviderModels } from "../src/runtime-auth.js";

type FakeModel = Record<string, unknown>;

function ctxWithTypes(byType: Record<string, readonly FakeModel[]>) {
  const registered = new Map<string, Record<string, unknown>>();
  return {
    registered,
    ctx: {
      modelRegistry: {
        getModelsOfType: (type: string, provider?: string) =>
          (byType[type] ?? []).filter((model) => provider === undefined || model.provider === provider),
        getRegisteredProviderConfig: (provider: string) => registered.get(provider),
        registerProvider: (provider: string, config: Record<string, unknown>) => registered.set(provider, config),
        unregisterProvider: (provider: string) => registered.delete(provider),
      },
    } as never,
  };
}

const chat = {
  provider: "github-copilot",
  id: "claude-sonnet-5.5",
  name: "Claude Sonnet 5.5",
  api: "openai-completions",
  input: ["text", "image"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 200_000,
  maxTokens: 8192,
  reasoning: true,
  promptCache: { short: 300, long: 3_600 },
  inputLimits: { maxRequestBytes: 1_000_000 },
  samplingParams: { temperature: 0.7 },
  samplingParamsByThinkingLevel: { off: { temperature: 0.7 } },
  rank: 1,
  label: "Sonnet",
};
const classifier = { provider: "github-copilot", id: "gpt-6-luna-decisions", name: "Luna decisions" };
const image = { provider: "github-copilot", id: "image-model", name: "Image model" };

test("readProviderModels keeps chat model fields beyond the normalized set", () => {
  const { ctx } = ctxWithTypes({ chat: [chat] });
  const [model] = readProviderModels(ctx, "github-copilot") as unknown as FakeModel[];
  for (const key of [
    "promptCache",
    "inputLimits",
    "samplingParams",
    "samplingParamsByThinkingLevel",
    "rank",
    "label",
  ]) {
    assert.deepEqual(model?.[key], chat[key as keyof typeof chat], key);
  }
});

test("readProviderModels includes image and classifier models with their type", () => {
  const { ctx } = ctxWithTypes({ chat: [chat], image: [image], classifier: [classifier] });
  const models = readProviderModels(ctx, "github-copilot") as unknown as FakeModel[];
  assert.deepEqual(
    models.map((model) => [model.id, model.type]),
    [
      ["claude-sonnet-5.5", undefined],
      ["image-model", "image"],
      ["gpt-6-luna-decisions", "classifier"],
    ],
  );
});

test("readProviderModels falls back to getAll and ignores other providers", () => {
  const ctx = {
    modelRegistry: {
      getAll: () => [
        { provider: "github-copilot", id: "a" },
        { provider: "anthropic", id: "b" },
      ],
    },
  } as never;
  const models = readProviderModels(ctx, "github-copilot");
  assert.deepEqual(
    models.map((model) => model.id),
    ["a"],
  );
});

test("readProviderModels normalizes chat fields missing from the source", () => {
  const { ctx } = ctxWithTypes({ chat: [{ provider: "p", id: "m" }] });
  const [model] = readProviderModels(ctx, "p") as unknown as FakeModel[];
  assert.deepEqual(model?.input, ["text"]);
  assert.equal(model?.reasoning, false);
  assert.equal(model?.contextWindow, 0);
  assert.equal(model?.maxTokens, 0);
  assert.deepEqual(model?.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
});

const provider = { id: "github-copilot", displayName: "GitHub Copilot", requiresApiKeyBridge: false } as never;

function overlayModels(availableModelIds?: readonly string[], availableClassifierModelIds?: readonly string[]) {
  const { ctx, registered } = ctxWithTypes({
    chat: [chat, { ...chat, id: "other-chat", promptCache: undefined }],
    image: [image],
    classifier: [classifier, { ...classifier, id: "other-decisions" }],
  });
  const overlay = new RuntimeProviderOverlay(provider, "unused");
  assert.equal(overlay.apply(ctx, overlay.beginOperation(), {}, availableModelIds, availableClassifierModelIds), true);
  return (registered.get("github-copilot")?.models ?? []) as FakeModel[];
}

test("the overlay keeps decision models and chat model fields for the account", () => {
  const models = overlayModels(["claude-sonnet-5.5"]);
  assert.deepEqual(
    models.map((model) => model.id),
    ["claude-sonnet-5.5", "gpt-6-luna-decisions", "other-decisions"],
  );
  assert.deepEqual(models[0]?.promptCache, chat.promptCache);
});

test("a decision-only list leaves chat and image models unfiltered", () => {
  const models = overlayModels(undefined, [classifier.id]);
  assert.deepEqual(
    models.map((model) => model.id),
    [chat.id, "other-chat", image.id, classifier.id],
  );
});

test("the overlay filters decision models by availableClassifierModelIds", () => {
  const models = overlayModels(["claude-sonnet-5.5"], ["gpt-6-luna-decisions"]);
  assert.deepEqual(
    models.map((model) => model.id),
    ["claude-sonnet-5.5", "gpt-6-luna-decisions"],
  );
});
