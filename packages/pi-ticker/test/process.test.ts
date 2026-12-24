import assert from "node:assert/strict";
import { type ChildProcess, fork } from "node:child_process";
import { once } from "node:events";
import { lstat, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished, test, vi } from "vitest";
import { quoteEndpoint } from "../src/quote-ipc.js";

const ipc = test.runIf((process.platform === "darwin" || process.platform === "linux") && process.getuid !== undefined);
const wait = (condition: () => void) => vi.waitFor(condition, { timeout: 2000, interval: 10 });

async function poll(processes: { child: ChildProcess }[]) {
  await Promise.all(
    processes.map(async ({ child }) => {
      const ack = once(child, "message");
      child.send({ advance: 30_000 });
      const [message] = await ack;
      assert.deepEqual(message, { advanced: 30_000 });
    }),
  );
  for (const { child } of processes) child.send({ poll: true });
}

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "ticker-process-"));
  const children: ChildProcess[] = [];
  const calls: string[] = [];
  const pending: Array<() => void> = [];
  const providers = new Set<ChildProcess>();
  let hold = true;
  const path = quoteEndpoint(dir);
  onTestFinished(async () => {
    await Promise.all(
      children.map(async (child) => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exit = once(child, "exit");
        child.kill("SIGKILL");
        await exit;
      }),
    );
    if (path) await rm(path, { force: true });
    await rm(dir, { recursive: true, force: true });
  });
  const spawn = async (mode: "tui" | "rpc", platform?: "no-uid") => {
    const child = fork(join(import.meta.dirname, "ticker-process.mjs"), [mode, ...(platform ? [platform] : [])], {
      env: { ...process.env, PI_CODING_AGENT_DIR: dir },
      execArgv: [],
    });
    children.push(child);
    const widgets: string[] = [];
    child.on("message", (message: { widget?: string; request?: string; id?: number }) => {
      if (message.widget) widgets.push(message.widget);
      if (!message.request) return;
      providers.add(child);
      calls.push(message.request);
      const reply = () => child.send({ id: message.id, price: 110 });
      if (hold) pending.push(reply);
      else reply();
    });
    await once(child, "message");
    return { child, widgets };
  };
  const release = () => {
    hold = false;
    for (const reply of pending.splice(0)) reply();
  };
  const finish = async (shutdown: boolean) => {
    const active = children.filter((child) => child.connected);
    const finished = active.map((child) => once(child, "exit"));
    for (const child of active) child.send({ shutdown });
    for (const result of await Promise.all(finished)) assert.deepEqual(result, [0, null]);
    if (shutdown && path) await assert.rejects(lstat(path), { code: "ENOENT" });
  };
  return { dir, calls, providers, spawn, release, finish };
}

test("without a user ID each process fetches directly and does not expose a socket", async () => {
  const { dir, calls, providers, spawn, release, finish } = await fixture();
  release();
  const [a, b] = await Promise.all([spawn("rpc", "no-uid"), spawn("tui", "no-uid")]);
  for (const { child } of [a, b]) child.send({ start: ["NVDA"] });
  await wait(() => assert.ok(a.widgets.length && b.widgets.length));
  assert.deepEqual(calls, ["NVDA", "NVDA"]);
  assert.equal(providers.size, 2);
  const path = quoteEndpoint(dir);
  if (path) await assert.rejects(lstat(path), { code: "ENOENT" });
  await finish(true);
});

ipc(
  "independent ticker processes share overlapping symbols, expire results and recover after leader exit",
  async () => {
    const { dir, calls, providers, spawn, release, finish } = await fixture();
    const [a, b, c] = await Promise.all([spawn("tui"), spawn("rpc"), spawn("rpc")]);
    a.child.send({ start: ["NVDA", "AAPL"] });
    b.child.send({ start: ["MSFT", "NVDA"] });
    await wait(() => assert.ok(calls.includes("AAPL") && calls.includes("MSFT") && calls.includes("NVDA")));
    release();
    await wait(() => assert.ok(a.widgets.length && b.widgets.length));
    assert.deepEqual(calls.sort(), ["AAPL", "MSFT", "NVDA"]);
    assert.equal(providers.size, 1);
    assert.match(a.widgets[0], /NVDA \$110.*AAPL \$110/s);
    assert.doesNotMatch(a.widgets[0], /MSFT/);
    assert.match(b.widgets[0], /MSFT \$110.*NVDA \$110/s);
    assert.doesNotMatch(b.widgets[0], /AAPL/);

    c.child.send({ start: ["MSFT", "NVDA"] });
    await wait(() => assert.equal(c.widgets.length, 1));
    assert.equal(calls.length, 3);

    calls.length = 0;
    await poll([a, b, c]);
    await wait(() => assert.ok([a, b, c].every(({ widgets }) => widgets.length === 2)));
    assert.deepEqual(calls.sort(), ["AAPL", "MSFT", "NVDA"]);
    assert.equal(providers.size, 1);
    const [leader] = providers;
    providers.clear();
    const exit = once(leader, "exit");
    leader.kill("SIGKILL");
    await exit;
    calls.length = 0;
    const remaining = [a, b, c].filter(({ child }) => child !== leader);
    await poll(remaining);
    await wait(() => assert.ok(remaining.every(({ widgets }) => widgets.length === 3)));
    assert.deepEqual(calls.sort(), remaining.includes(a) ? ["AAPL", "MSFT", "NVDA"] : ["MSFT", "NVDA"]);
    assert.equal(providers.size, 1);
    assert.deepEqual(await readdir(dir), []);
    await finish(true);
  },
);

ipc("disjoint watchlists share one provider and its idle listener does not prevent natural exit", async () => {
  const { calls, providers, spawn, release, finish } = await fixture();
  release();
  const [a, b] = await Promise.all([spawn("rpc"), spawn("rpc")]);
  a.child.send({ start: ["AAPL"] });
  b.child.send({ start: ["MSFT"] });
  await wait(() => assert.ok(a.widgets.length && b.widgets.length));
  assert.deepEqual(calls.sort(), ["AAPL", "MSFT"]);
  assert.equal(providers.size, 1);
  await finish(false);
});
