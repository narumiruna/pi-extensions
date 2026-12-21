import assert from "node:assert/strict";
import { test } from "vitest";
import { S3Client } from "../src/engine/backends/s3/s3-client.js";
import { requiredConfig } from "./data-fixtures.js";

test("S3 reads request a signed identity representation without changing mutation headers", async () => {
  const seen: Array<{ method: string; encoding: string | null; authorization: string }> = [];
  await withFetch(
    async (_input, init) => {
      const headers = new Headers(init?.headers);
      seen.push({
        method: init?.method ?? "GET",
        encoding: headers.get("accept-encoding"),
        authorization: headers.get("authorization") ?? "",
      });
      return Response.json({ snapshot: "ok" }, { headers: { etag: '"object"' } });
    },
    async () => {
      const client = new S3Client(s3Config());
      await client.getJson("latest.json");
      await client.getBuffer("snapshots/old.json.gz");
      await client.diagnoseRead("latest.json");
      await client.putJson("latest.json", {});
      await client.delete("probe");
    },
  );
  assert.deepEqual(
    seen.map(({ method, encoding }) => ({ method, encoding })),
    [
      { method: "GET", encoding: "identity" },
      { method: "GET", encoding: "identity" },
      { method: "GET", encoding: "identity" },
      { method: "PUT", encoding: null },
      { method: "DELETE", encoding: null },
    ],
  );
  for (const request of seen) {
    if (request.method === "GET") assert.match(request.authorization, /SignedHeaders=accept-encoding;/u);
    else assert.doesNotMatch(request.authorization, /accept-encoding/u);
  }
});

test("S3 JSON reads reject oversized response bodies", async () => {
  await withFetch(
    async () => new Response(JSON.stringify({ value: "x".repeat(2 * 1024 * 1024) })),
    async () => {
      await assert.rejects(new S3Client(s3Config()).getJson("latest.json"), /exceeds.*limit/i);
    },
  );
});

test("S3 errors redact configured credentials and bound response text", async () => {
  const base = s3Config();
  const config = {
    ...base,
    profile: { ...base.profile, endpoint: `${base.profile.endpoint}?token=query-secret` },
  };
  const responseBody = `${config.profile.accessKeyId} ${config.profile.secretAccessKey} ${config.profile.sessionToken} query-secret ${"x".repeat(128 * 1024)}`;
  await withFetch(
    async () => new Response(responseBody, { status: 403 }),
    async () => {
      await assert.rejects(new S3Client(config).getJson("latest.json"), (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.doesNotMatch(error.message, /access-key|secret-key|session-token|query-secret/);
        assert.ok(error.message.length < 70 * 1024);
        return true;
      });
    },
  );
});

test("S3 requests enforce a hard transport deadline", async () => {
  await withFetch(
    async (_input, init) => hangingResponse(init?.signal),
    async () => {
      await assert.rejects(new S3Client(s3Config(), undefined, 5).getJson("latest.json"), /timed out/i);
      await assert.rejects(
        new S3Client(s3Config(), undefined, 5).putBuffer(
          "snapshots/new.json.gz",
          Buffer.from("snapshot"),
          "application/gzip",
        ),
        /timed out/i,
      );
    },
  );
});

test("R2 retries a rejected session token once without the token", async () => {
  const seenTokens: Array<string | null> = [];
  await withFetch(
    async (_input, init) => {
      const headers = new Headers(init?.headers);
      assert.equal(headers.get("accept-encoding"), "identity");
      assert.match(headers.get("authorization") ?? "", /SignedHeaders=accept-encoding;/u);
      const token = headers.get("x-amz-security-token");
      seenTokens.push(token);
      if (token) {
        return new Response("<Error><Code>InvalidArgument</Code><Message>X-Amz-Security-Token</Message></Error>", {
          status: 400,
        });
      }
      return Response.json({ snapshot: "ok" });
    },
    async () => {
      const result = await new S3Client(s3Config()).getJson<{ snapshot: string }>("latest.json");
      assert.equal(result.value?.snapshot, "ok");
      assert.deepEqual(seenTokens, ["session-token", null]);
    },
  );
});

test.each(["GET", "PUT", "DELETE"] as const)(
  "R2 %s token fallback preserves the request and remembers successful static-key authentication",
  async (method) => {
    const seen: RequestInit[] = [];
    await withFetch(
      async (_input, init) => {
        seen.push(init ?? {});
        return new Headers(init?.headers).has("x-amz-security-token")
          ? new Response("<Error><Code>InvalidArgument</Code><Message>X-Amz-Security-Token</Message></Error>", {
              status: 400,
            })
          : Response.json({ snapshot: "ok" });
      },
      async () => {
        const client = new S3Client(s3Config());
        for (let operation = 0; operation < 2; operation += 1) {
          if (method === "GET") await client.getJson("latest.json");
          else if (method === "DELETE") await client.delete("probe");
          else {
            await client.putBuffer("snapshot", Buffer.from("private-snapshot"), "application/gzip", {
              ifMatch: '"revision"',
            });
          }
        }
      },
    );
    assert.deepEqual(
      seen.map((request) => new Headers(request.headers).get("x-amz-security-token")),
      ["session-token", null, null],
    );
    for (const request of seen) {
      assert.equal(request.method, method);
      assert.equal(request.redirect, "error");
      const headers = new Headers(request.headers);
      if (method === "PUT") {
        assert.equal(headers.get("if-match"), '"revision"');
        assert.equal(headers.get("content-type"), "application/gzip");
        assert.match(headers.get("authorization") ?? "", /SignedHeaders=[^ ]*if-match/u);
        assert.equal(Buffer.from(request.body as Uint8Array).toString(), "private-snapshot");
      } else {
        assert.equal(request.body, undefined);
      }
    }
  },
);

test("R2 keeps a valid temporary token on later requests", async () => {
  const tokens: Array<string | null> = [];
  await withFetch(
    async (_input, init) => {
      tokens.push(new Headers(init?.headers).get("x-amz-security-token"));
      assert.equal(init?.redirect, "error");
      return Response.json({ snapshot: "ok" });
    },
    async () => {
      const client = new S3Client(s3Config());
      await client.getJson("latest.json");
      await client.putJson("latest.json", { snapshot: "new" }, { ifMatch: '"revision"' });
      await client.delete("probe");
    },
  );
  assert.deepEqual(tokens, ["session-token", "session-token", "session-token"]);
});

test("S3 operations forward an already-aborted signal to transport", async () => {
  let calls = 0;
  const controller = new AbortController();
  controller.abort(new DOMException("cancelled", "AbortError"));
  await withFetch(
    async (_input, init) => {
      calls += 1;
      assert.equal(init?.signal?.aborted, true);
      throw init?.signal?.reason;
    },
    async () => {
      await assert.rejects(
        new S3Client(s3Config(), controller.signal).getJson("latest.json"),
        (error: unknown) => error instanceof Error && error.name === "AbortError",
      );
      assert.equal(calls, 1);
    },
  );
});

function s3Config() {
  const flat = requiredConfig();
  return {
    type: "s3" as const,
    profile: {
      kind: "s3-compatible" as const,
      endpoint: flat.endpoint,
      region: "auto",
      accessKeyId: flat.accessKeyId,
      secretAccessKey: flat.secretAccessKey,
      sessionToken: "session-token",
    },
    destination: { bucket: flat.bucket, prefix: "pi-sync", namespace: "default" },
  };
}

function hangingResponse(signal?: AbortSignal | null) {
  return new Promise<Response>((_resolve, reject) => {
    const keepAlive = setInterval(() => undefined, 1_000);
    signal?.addEventListener(
      "abort",
      () => {
        clearInterval(keepAlive);
        reject(signal.reason);
      },
      { once: true },
    );
  });
}

async function withFetch<T>(fetch: typeof globalThis.fetch, fn: () => Promise<T>) {
  const original = globalThis.fetch;
  globalThis.fetch = fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = original;
  }
}
