import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { type RemoteCompactionRequest, requestRemoteCompaction } from "../src/remote.js";

const loader = vi.hoisted(() => ({
  entered: Promise.withResolvers<void>(),
  release: Promise.withResolvers<void>(),
  dispatch: vi.fn(),
}));
vi.mock("../src/remote-context-management.js", async () => {
  loader.entered.resolve();
  await loader.release.promise;
  return { requestContextManagement: loader.dispatch };
});

test("never dispatches a transport whose compaction was replaced during its first load", async () => {
  const request = {
    protocol: "context-management",
    signal: new AbortController().signal,
  } as RemoteCompactionRequest;
  let current = true;
  const result = requestRemoteCompaction(request, () => current);
  try {
    await loader.entered.promise;
    current = false;
    loader.release.resolve();
    await assert.rejects(result, { name: "AbortError" });
    assert.equal(loader.dispatch.mock.calls.length, 0);
  } finally {
    loader.release.resolve();
    await result.catch(() => undefined);
  }
});
