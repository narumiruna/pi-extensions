import assert from "node:assert/strict";
import { test } from "vitest";
import { readProviderModels } from "../src/runtime-auth.js";

function ctxWith(models: readonly Record<string, unknown>[]) {
  return {
    modelRegistry: {
      getAll: () => models,
    },
  } as never;
}

test("readProviderModels preserves fields beyond the normalized set", () => {
  const source = {
    provider: "github-copilot",
    id: "claude-sonnet-5.5",
    name: "Claude Sonnet 5.5",
    api: "text",
    input: ["text", "image"],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: 200_000,
    maxTokens: 8192,
    reasoning: true,
    promptCache: { short: 600, long: 3_600 },
    inputLimits: { maxRequestBytes: 1_000_000 },
    samplingParams: { temperature: 0.7 },
    samplingParamsByThinkingLevel: { off: { temperature: 0.7 } },
    rank: 1,
    label: "Sonnet",
    type: "classifier",
    customField: "preserved",
  };
  const result = readProviderModels(ctxWith([source]), "github-copilot");
  assert.equal(result.length, 1);
  const model = result[0];
  assert.equal(model.promptCache, source.promptCache);
  assert.equal(model.inputLimits, source.inputLimits);
  assert.equal(model.samplingParams, source.samplingParams);
  assert.equal(model.samplingParamsByThinkingLevel, source.samplingParamsByThinkingLevel);
  assert.equal(model.rank, source.rank);
  assert.equal(model.label, source.label);
  assert.equal(model.type, source.type);
  assert.equal(model.customField, source.customField);
});

test("readProviderModels ignores models from other providers", () => {
  const result = readProviderModels(
    ctxWith([
      { provider: "github-copilot", id: "a" },
      { provider: "anthropic", id: "b" },
    ]),
    "github-copilot",
  );
  assert.equal(result.length, 1);
  assert.equal(result[0].id, "a");
});

test("readProviderModels normalizes fields missing from the source", () => {
  const result = readProviderModels(ctxWith([{ provider: "p", id: "m" }]), "p");
  assert.equal(result.length, 1);
  const model = result[0];
  assert.deepEqual(model.input, ["text"]);
  assert.equal(model.reasoning, false);
  assert.equal(model.contextWindow, 0);
  assert.equal(model.maxTokens, 0);
  assert.deepEqual(model.cost, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
});
