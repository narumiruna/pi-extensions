import assert from "node:assert/strict";
import { test } from "vitest";
import {
  googleTextStreamResponse,
  jsonErrorResponse,
  openAIResponsesFailedStreamResponse,
  openAIResponsesTextStreamResponse,
  runProviderRetryScenario,
} from "../../../test/provider-retry-fixture.js";
import { createPiLangfuseSession } from "../src/pi-session.js";
import { createLangfuseRuntimeFromBackend } from "../src/runtime-core.js";
import { FakeBackend } from "./support.js";

test("real openai-responses 429 -> 200 retry stays on one successful generation with emitted status and headers", async () => {
  const backend = new FakeBackend();
  const runtime = createLangfuseRuntimeFromBackend(backend);
  const langfuseSession = createPiLangfuseSession(runtime);

  try {
    const result = await runProviderRetryScenario({
      provider: "openai",
      maxRetries: 2,
      extensionFactories: [langfuseSession.extension],
      responses: [
        jsonErrorResponse(
          429,
          { error: { message: "Rate limit exceeded", type: "rate_limit_error" } },
          {
            "retry-after": "0",
            "x-request-id": "req-429",
            authorization: "secret-should-not-export",
          },
        ),
        openAIResponsesTextStreamResponse("Recovered response", {
          headers: {
            "x-request-id": "req-200",
            "x-ratelimit-remaining-requests": "99",
            "set-cookie": "private-cookie",
          },
        }),
      ],
    });

    assert.equal(result.fetchCalls, 2);
    assert.equal(result.observed.requestCount, 1);
    assert.deepEqual(
      result.observed.responses.map(({ status }) => status),
      [429, 200],
    );
    assert.equal(result.observed.responses[0]?.headers["retry-after"], "0");
    assert.equal(result.observed.responses[0]?.headers["x-request-id"], "req-429");
    assert.equal(result.observed.responses[1]?.headers["x-request-id"], "req-200");
    assert.equal(result.observed.responses[1]?.headers["x-ratelimit-remaining-requests"], "99");

    const agents = backend.observations.filter(({ name }) => name === "pi.agent");
    const generations = backend.observations.filter(({ name }) => name === "pi.llm");
    assert.equal(agents.length, 1);
    assert.equal(generations.length, 1);

    const generation = generations[0];
    assert.ok(generation?.ended);
    const generationMetadata = generation.updates.at(-1)?.metadata;
    assert.deepEqual(
      generationMetadata?.["http.response.status_codes"],
      result.observed.responses.map(({ status }) => status),
    );
    assert.equal(generationMetadata?.["http.response.status_code"], 200);
    assert.equal(generationMetadata?.["http.response.attempt_count"], 2);
    assert.equal(generationMetadata?.["http.response.retry_count"], 1);
    assert.deepEqual(generationMetadata?.["http.response.headers"], {
      "retry-after": result.observed.responses[0]?.headers["retry-after"],
      "x-request-id": result.observed.responses[1]?.headers["x-request-id"],
      "x-ratelimit-remaining-requests": result.observed.responses[1]?.headers["x-ratelimit-remaining-requests"],
    });
    assert.equal(
      generation.updates.some(({ level }) => level === "ERROR"),
      false,
    );

    const rootMetadata = agents[0]?.updates.at(-1)?.metadata;
    assert.equal(rootMetadata?.["pi.trace.outcome"], "recovered_success");
    assert.equal(rootMetadata?.["pi.trace.generation_count"], 1);
    assert.equal(rootMetadata?.["pi.trace.recovered_error_count"], 1);
    assert.equal(
      agents[0]?.updates.some(({ level }) => level === "ERROR"),
      false,
    );
  } finally {
    await langfuseSession.dispose();
    await runtime.shutdown();
  }
});

test("real openai-responses request ending in an HTTP error records all failed statuses on one failed generation", async () => {
  const backend = new FakeBackend();
  const runtime = createLangfuseRuntimeFromBackend(backend);
  const langfuseSession = createPiLangfuseSession(runtime);

  try {
    const result = await runProviderRetryScenario({
      provider: "openai",
      maxRetries: 1,
      extensionFactories: [langfuseSession.extension],
      responses: [
        jsonErrorResponse(
          429,
          { error: { message: "Rate limit exceeded", type: "rate_limit_error" } },
          {
            "retry-after": "0",
            "x-request-id": "req-429",
          },
        ),
        jsonErrorResponse(
          503,
          { error: { message: "Service unavailable", type: "server_error" } },
          {
            "retry-after": "2",
            "x-request-id": "req-503",
          },
        ),
      ],
    });

    assert.equal(result.fetchCalls, 2);
    assert.equal(result.observed.requestCount, 1);
    assert.deepEqual(
      result.observed.responses.map(({ status }) => status),
      [429, 503],
    );

    const agents = backend.observations.filter(({ name }) => name === "pi.agent");
    const generations = backend.observations.filter(({ name }) => name === "pi.llm");
    assert.equal(agents.length, 1);
    assert.equal(generations.length, 1);

    const generation = generations[0];
    assert.ok(generation?.ended);
    const generationUpdate = generation.updates.at(-1);
    assert.equal(generationUpdate?.level, "ERROR");
    assert.deepEqual(
      generationUpdate?.metadata?.["http.response.status_codes"],
      result.observed.responses.map(({ status }) => status),
    );
    assert.equal(generationUpdate?.metadata?.["http.response.status_code"], 503);
    assert.equal(generationUpdate?.metadata?.["http.response.attempt_count"], 2);
    assert.equal(generationUpdate?.metadata?.["http.response.retry_count"], 1);
    assert.deepEqual(generationUpdate?.metadata?.["http.response.headers"], {
      "retry-after": result.observed.responses[1]?.headers["retry-after"],
      "x-request-id": result.observed.responses[1]?.headers["x-request-id"],
    });

    const rootUpdate = agents[0]?.updates.at(-1);
    assert.equal(rootUpdate?.level, "ERROR");
    assert.equal(rootUpdate?.metadata?.["pi.trace.outcome"], "error");
    assert.equal(rootUpdate?.metadata?.["pi.trace.generation_count"], 1);
    assert.equal(rootUpdate?.metadata?.["pi.trace.recovered_error_count"], 0);
  } finally {
    await langfuseSession.dispose();
    await runtime.shutdown();
  }
});

test("real openai-responses 429 -> 200 stream failure is still reported as an error", async () => {
  const backend = new FakeBackend();
  const runtime = createLangfuseRuntimeFromBackend(backend);
  const langfuseSession = createPiLangfuseSession(runtime);

  try {
    const result = await runProviderRetryScenario({
      provider: "openai",
      maxRetries: 1,
      extensionFactories: [langfuseSession.extension],
      responses: [
        jsonErrorResponse(
          429,
          { error: { message: "Rate limit exceeded", type: "rate_limit_error" } },
          { "retry-after": "0" },
        ),
        openAIResponsesFailedStreamResponse("Mid-stream provider error", {
          "x-request-id": "req-stream-fail",
        }),
      ],
    });

    assert.equal(result.fetchCalls, 2);
    assert.deepEqual(
      result.observed.responses.map(({ status }) => status),
      [429, 200],
    );

    const agents = backend.observations.filter(({ name }) => name === "pi.agent");
    const generations = backend.observations.filter(({ name }) => name === "pi.llm");
    assert.equal(agents.length, 1);
    assert.equal(generations.length, 1);

    const generationUpdate = generations[0]?.updates.at(-1);
    assert.equal(generationUpdate?.level, "ERROR");
    assert.deepEqual(generationUpdate?.metadata?.["http.response.status_codes"], [429, 200]);
    assert.equal(generationUpdate?.metadata?.["http.response.status_code"], 200);

    const rootUpdate = agents[0]?.updates.at(-1);
    assert.equal(rootUpdate?.level, "ERROR");
    assert.equal(rootUpdate?.metadata?.["pi.trace.outcome"], "error");
    assert.equal(rootUpdate?.metadata?.["pi.trace.recovered_error_count"], 0);
  } finally {
    await langfuseSession.dispose();
    await runtime.shutdown();
  }
});

test("real google-generative-ai headerless 429 retry stays on one recovered generation", async () => {
  const backend = new FakeBackend();
  const runtime = createLangfuseRuntimeFromBackend(backend);
  const langfuseSession = createPiLangfuseSession(runtime);

  try {
    const result = await runProviderRetryScenario({
      provider: "google",
      maxRetries: 1,
      extensionFactories: [langfuseSession.extension],
      responses: [
        jsonErrorResponse(429, { error: { code: 429, message: "Resource exhausted", status: "RESOURCE_EXHAUSTED" } }),
        googleTextStreamResponse("Recovered from Gemini"),
      ],
    });

    assert.equal(result.fetchCalls, 2);
    assert.equal(result.observed.requestCount, 1);
    assert.deepEqual(result.observed.responses, [{ status: 429, headers: {} }]);

    const agents = backend.observations.filter(({ name }) => name === "pi.agent");
    const generations = backend.observations.filter(({ name }) => name === "pi.llm");
    assert.equal(agents.length, 1);
    assert.equal(generations.length, 1);

    const generationMetadata = generations[0]?.updates.at(-1)?.metadata;
    assert.deepEqual(generationMetadata?.["http.response.status_codes"], [429]);
    assert.equal(generationMetadata?.["http.response.status_code"], 429);
    assert.equal(generationMetadata?.["http.response.headers"], undefined);
    assert.equal(
      generations[0]?.updates.some(({ level }) => level === "ERROR"),
      false,
    );

    const rootMetadata = agents[0]?.updates.at(-1)?.metadata;
    assert.equal(rootMetadata?.["pi.trace.outcome"], "recovered_success");
    assert.equal(rootMetadata?.["pi.trace.generation_count"], 1);
    assert.equal(rootMetadata?.["pi.trace.recovered_error_count"], 1);
  } finally {
    await langfuseSession.dispose();
    await runtime.shutdown();
  }
});
