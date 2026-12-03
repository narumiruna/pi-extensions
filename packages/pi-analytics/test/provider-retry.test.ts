import assert from "node:assert/strict";
import { test } from "vitest";
import {
  googleTextStreamResponse,
  jsonErrorResponse,
  openAIResponsesFailedStreamResponse,
  openAIResponsesTextStreamResponse,
  runProviderRetryScenario,
} from "../../../test/provider-retry-fixture.js";
import { type AnalyticsStorePort, createAnalyticsExtension } from "../src/analytics.js";
import { type AnalyticsSnapshot, querySnapshot, type TimeRange } from "../src/storage/queries.js";
import type { SettledRun } from "../src/types.js";

class MemoryAnalyticsStore implements AnalyticsStorePort {
  readonly path = "/tmp/pi-analytics-provider-retry";
  readonly runs: SettledRun[] = [];

  async recordRun(run: SettledRun): Promise<void> {
    this.runs.push(run);
  }

  async getSnapshot(range: TimeRange): Promise<AnalyticsSnapshot> {
    return querySnapshot(this.runs, range);
  }

  async clearAll(): Promise<{ cleanupIncomplete: boolean }> {
    this.runs.length = 0;
    return { cleanupIncomplete: false };
  }

  async close(): Promise<void> {}
}

test("real openai-responses 429 -> 200 retry stays on one successful generation", async () => {
  const store = new MemoryAnalyticsStore();
  const analytics = createAnalyticsExtension({ createStore: () => store });

  const result = await runProviderRetryScenario({
    provider: "openai",
    maxRetries: 2,
    extensionFactories: [analytics],
    responses: [
      jsonErrorResponse(
        429,
        { error: { message: "Rate limit exceeded", type: "rate_limit_error" } },
        { "retry-after": "0", "x-request-id": "req-429" },
      ),
      openAIResponsesTextStreamResponse("Recovered response", {
        headers: { "x-request-id": "req-200" },
      }),
    ],
  });

  assert.equal(result.fetchCalls, 2);
  assert.equal(result.observed.requestCount, 1);
  assert.deepEqual(
    result.observed.responses.map(({ status }) => status),
    [429, 200],
  );

  assert.equal(store.runs.length, 1);
  const run = store.runs[0];
  assert.ok(run);
  assert.equal(run.outcome, "recovered_success");
  assert.equal(run.generations.length, 1);
  assert.equal(run.generations[0]?.outcome, "stop");
  assert.deepEqual(
    run.generations[0]?.responses.map(({ status }) => status),
    result.observed.responses.map(({ status }) => status),
  );
  assert.equal(run.providerErrors.length, 0);
  assert.equal(run.providerErrorCount, 1);
  assert.equal(run.recoveredErrorCount, 1);

  const snapshot = await querySnapshot(store.runs, { fromMs: 0, toMs: Date.now() + 10_000 });
  assert.equal(snapshot.overview.responseCycles, 1);
  assert.equal(snapshot.overview.llmCalls, 1);
  assert.equal(snapshot.reliability.http429, 1);
  assert.equal(snapshot.reliability.http5xx, 0);
  assert.equal(snapshot.reliability.recovered, 1);
  assert.equal(snapshot.reliability.terminal, 0);
});

test("real openai-responses request ending in an HTTP error records failed statuses on one failed generation", async () => {
  const store = new MemoryAnalyticsStore();
  const analytics = createAnalyticsExtension({ createStore: () => store });

  const result = await runProviderRetryScenario({
    provider: "openai",
    maxRetries: 1,
    extensionFactories: [analytics],
    responses: [
      jsonErrorResponse(
        429,
        { error: { message: "Rate limit exceeded", type: "rate_limit_error" } },
        { "retry-after": "0" },
      ),
      jsonErrorResponse(
        503,
        { error: { message: "Service unavailable", type: "server_error" } },
        { "retry-after": "2" },
      ),
    ],
  });

  assert.equal(result.fetchCalls, 2);
  assert.equal(result.observed.requestCount, 1);
  assert.deepEqual(
    result.observed.responses.map(({ status }) => status),
    [429, 503],
  );

  assert.equal(store.runs.length, 1);
  const run = store.runs[0];
  assert.ok(run);
  assert.equal(run.outcome, "error");
  assert.equal(run.generations.length, 1);
  assert.equal(run.generations[0]?.outcome, "error");
  assert.deepEqual(
    run.generations[0]?.responses.map(({ status }) => status),
    result.observed.responses.map(({ status }) => status),
  );
  assert.equal(run.providerErrors.length, 1);
  assert.equal(run.providerErrors[0]?.terminal, true);
  assert.equal(run.providerErrors[0]?.recovered, false);
  assert.equal(run.recoveredErrorCount, 0);

  const snapshot = await querySnapshot(store.runs, { fromMs: 0, toMs: Date.now() + 10_000 });
  assert.equal(snapshot.overview.responseCycles, 1);
  assert.equal(snapshot.overview.llmCalls, 1);
  assert.equal(snapshot.reliability.http429, 1);
  assert.equal(snapshot.reliability.http5xx, 1);
  assert.equal(snapshot.reliability.recovered, 0);
  assert.equal(snapshot.reliability.terminal, 1);
});

test("real openai-responses 429 -> 200 stream failure is not counted as recovered", async () => {
  const store = new MemoryAnalyticsStore();
  const analytics = createAnalyticsExtension({ createStore: () => store });

  const result = await runProviderRetryScenario({
    provider: "openai",
    maxRetries: 1,
    extensionFactories: [analytics],
    responses: [
      jsonErrorResponse(
        429,
        { error: { message: "Rate limit exceeded", type: "rate_limit_error" } },
        { "retry-after": "0" },
      ),
      openAIResponsesFailedStreamResponse("Mid-stream provider error"),
    ],
  });

  assert.equal(result.fetchCalls, 2);
  assert.deepEqual(
    result.observed.responses.map(({ status }) => status),
    [429, 200],
  );

  assert.equal(store.runs.length, 1);
  const run = store.runs[0];
  assert.ok(run);
  assert.equal(run.outcome, "error");
  assert.equal(run.generations.length, 1);
  assert.equal(run.generations[0]?.outcome, "error");
  assert.deepEqual(
    run.generations[0]?.responses.map(({ status }) => status),
    [429, 200],
  );
  assert.equal(run.providerErrors.length, 1);
  assert.equal(run.providerErrors[0]?.terminal, true);
  assert.equal(run.providerErrors[0]?.recovered, false);
  assert.equal(run.recoveredErrorCount, 0);
});

test("real google-generative-ai headerless 429 retry counts as recovered when the generation succeeds", async () => {
  const store = new MemoryAnalyticsStore();
  const analytics = createAnalyticsExtension({ createStore: () => store });

  const result = await runProviderRetryScenario({
    provider: "google",
    maxRetries: 1,
    extensionFactories: [analytics],
    responses: [
      jsonErrorResponse(429, { error: { code: 429, message: "Resource exhausted", status: "RESOURCE_EXHAUSTED" } }),
      googleTextStreamResponse("Recovered from Gemini"),
    ],
  });

  assert.equal(result.fetchCalls, 2);
  assert.equal(result.observed.requestCount, 1);
  assert.deepEqual(result.observed.responses, [{ status: 429, headers: {} }]);

  assert.equal(store.runs.length, 1);
  const run = store.runs[0];
  assert.ok(run);
  assert.equal(run.outcome, "recovered_success");
  assert.equal(run.generations.length, 1);
  assert.equal(run.generations[0]?.outcome, "stop");
  assert.deepEqual(
    run.generations[0]?.responses.map(({ status }) => status),
    [429],
  );
  assert.equal(run.providerErrorCount, 1);
  assert.equal(run.recoveredErrorCount, 1);
});
