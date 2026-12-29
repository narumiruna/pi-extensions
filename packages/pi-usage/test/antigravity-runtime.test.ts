import fs, { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { afterEach, expect, test, vi } from "vitest";
import { openRouterModel, usageApiRuntime } from "./fixtures/usage-api-runtime.js";

const execFile = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile,
}));

const model = { id: "gemini", name: "Gemini", provider: "antigravity", baseUrl: "" };
const mockAgy = join(tmpdir(), "mock-agy");

function usage(fraction: number, reset?: string) {
  const buckets = [{ id: "gemini-5h", window: "5h", remaining_fraction: fraction, reset_time: reset }];
  return { command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets }] } } };
}

function setCliUsage(fraction: number, reset?: string) {
  vi.stubEnv("AGY_BIN", mockAgy);
  execFile.mockImplementation((_file, _args, _options, callback) => {
    callback(null, JSON.stringify(usage(fraction, reset)));
    return {};
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  execFile.mockReset();
});

test("an unsupported quota command at startup never falls back to print mode", async () => {
  const runtime = await usageApiRuntime({ model });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, model);
    setCliUsage(0.12);
    const end = vi.fn();
    execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      callback(Object.assign(new Error("unknown command: private output"), { code: 2 }));
      return { stdin: { end } };
    });
    await runtime.emit("session_start");
    await vi.advanceTimersByTimeAsync(0);
    expect(execFile).toHaveBeenCalledExactlyOnceWith(
      mockAgy,
      ["usage", "--json"],
      expect.objectContaining({ timeout: 15_000, windowsHide: true, signal: expect.any(AbortSignal) }),
      expect.any(Function),
    );
    expect(end).toHaveBeenCalledOnce();
    expect(runtime.context.statuses.get("usage")).toContain("1.5.22");
    expect(runtime.context.statuses.get("usage")).not.toContain("private output");
    expect(vi.getTimerCount()).toBe(0);

    const session = runtime.ctx.sessionManager;
    runtime.pi.events.emit("accounts:selection-committed:v1", {
      session,
      sessionId: session.getSessionId(),
      providerId: model.provider,
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 5h:12%");
    expect(execFile).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(1);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test.each(["agy", "./agy", undefined])("does not start the CLI through a relative path or PATH: %s", async (bin) => {
  const runtime = await usageApiRuntime({ model, mode: "rpc" });
  const access = vi.spyOn(fs, "accessSync").mockImplementation(() => {
    throw new Error("not installed");
  });
  try {
    Object.assign(runtime.currentModel, model);
    setCliUsage(0.94);
    vi.stubEnv("AGY_BIN", bin);
    await runtime.emit("turn_start");
    await vi.waitFor(() => expect(runtime.context.statuses.get("usage")).not.toBe("checking"));
    expect(execFile).not.toHaveBeenCalled();
    expect(runtime.context.statuses.get("usage")).toContain("AGY_BIN");
  } finally {
    access.mockRestore();
    await runtime.close();
  }
});

test.each(["registered", "stale"])("a %s selection cannot hide a matching legacy alias", async (selection) => {
  const alias = { ...openRouterModel, provider: "antigravity" };
  const runtime = await usageApiRuntime({ model: alias, mode: "rpc" });
  try {
    Object.assign(runtime.ctx.modelRegistry, {
      getProvider: (id: string) => (id === alias.provider ? { baseUrl: "https://openrouter.ai" } : undefined),
    });
    setCliUsage(0.94);
    if (selection === "stale") Object.assign(runtime.currentModel, alias, { baseUrl: "https://cli.example.com" });
    expect(await runtime.query({ refresh: true })).toMatchObject({ status: "unavailable", reason: "auth-unavailable" });
    if (selection === "registered") Object.assign(runtime.currentModel, alias);
    const screens: string[] = [];
    runtime.ctx.ui.select = async (title) => {
      screens.push(title);
      return "Close";
    };
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(screens[0]).toContain("Rename the antigravity alias");
    expect(runtime.context.statuses.get("usage")).not.toContain("94%");
    expect(execFile).not.toHaveBeenCalled();
    expect(runtime.fetches).toHaveLength(0);
  } finally {
    await runtime.close();
  }
});

test.each(["", "{value} ↻ {reset}"])("a registration change suppresses later %j status updates", async (countdown) => {
  const alias = { ...openRouterModel, provider: "antigravity" };
  const runtime = await usageApiRuntime({ model: alias, mode: "rpc" });
  try {
    const registration = { baseUrl: "https://cli.example.com" };
    Object.assign(runtime.currentModel, alias);
    Object.assign(runtime.ctx.modelRegistry, { getProvider: () => registration });
    writeFileSync(join(runtime.directory, "pi-usage.json"), JSON.stringify({ statuslineDisplay: { countdown } }));
    await runtime.settings.reload();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T00:00:00Z"));
    setCliUsage(0.94, new Date(Date.now() + 90_000).toISOString());
    runtime.ctx.ui.select = async () => "Close";
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(runtime.context.statuses.get("usage")).toBe(countdown ? "agy gemini 94% ↻ 2m" : undefined);
    registration.baseUrl = "https://openrouter.ai";
    await vi.advanceTimersByTimeAsync(90_000);
    expect(runtime.context.statuses.get("usage")).toBeUndefined();
    expect(execFile).toHaveBeenCalledTimes(1);
    registration.baseUrl = "https://cli.example.com";
    setCliUsage(0.12);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 5h:12%");
    expect(execFile).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test.each(["menu close", "status query"])("periodic checks resume after a registration change at %s", async (phase) => {
  const alias = { ...openRouterModel, provider: "antigravity" };
  const runtime = await usageApiRuntime({ model: alias, mode: "rpc" });
  vi.useFakeTimers();
  try {
    const registration = { baseUrl: "https://cli.example.com" };
    Object.assign(runtime.currentModel, alias);
    Object.assign(runtime.ctx.modelRegistry, { getProvider: () => registration });
    setCliUsage(0.94);
    if (phase === "menu close") {
      runtime.ctx.ui.select = async () => {
        expect(runtime.context.statuses.get("usage")).toBe("agy gemini 5h:94%");
        registration.baseUrl = "https://openrouter.ai";
        return "Close";
      };
      await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    } else {
      execFile.mockImplementationOnce((_file, _args, _options, callback) => {
        registration.baseUrl = "https://openrouter.ai";
        callback(null, JSON.stringify(usage(0.94)));
        return {};
      });
      await runtime.emit("turn_start");
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(runtime.context.statuses.get("usage")).toBeUndefined();
    registration.baseUrl = "https://cli.example.com";
    setCliUsage(0.12);
    await vi.advanceTimersByTimeAsync(299_999);
    expect(execFile).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 5h:12%");
    expect(execFile).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("cancelling initial CLI loading clears the old countdown and keeps periodic checks", async () => {
  const runtime = await usageApiRuntime({ model, mode: "tui" });
  const tui = createTuiHarness({ width: 120, rows: 40 });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, model);
    vi.setSystemTime(new Date("2026-12-26T00:00:00Z"));
    setCliUsage(0.94, new Date(Date.now() + 90_000).toISOString());
    await runtime.emit("turn_start");
    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 94% ↻ 2m");
    const started = Promise.withResolvers<void>();
    execFile.mockImplementationOnce((_file, _args, options, callback) => {
      options.signal.addEventListener("abort", () => callback(options.signal.reason));
      started.resolve();
      return {};
    });
    Object.assign(runtime.ctx.ui, { custom: tui.custom });
    const pending = runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    await tui.waitForOpen();
    await started.promise;
    tui.press("ctrl+c");
    await pending;
    expect(runtime.context.statuses.get("usage")).toBeUndefined();
    setCliUsage(0.12);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(runtime.context.statuses.get("usage")).toBeUndefined();
    expect(execFile).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(210_000);
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 5h:12%");
    expect(execFile).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("an interrupted initial menu query clears a previous registration's status", async () => {
  const alias = { ...openRouterModel, provider: "antigravity" };
  const runtime = await usageApiRuntime({ model: alias, mode: "rpc" });
  try {
    const registration = { baseUrl: "https://cli.example.com" };
    Object.assign(runtime.currentModel, alias);
    Object.assign(runtime.ctx.modelRegistry, { getProvider: () => registration });
    setCliUsage(0.94);
    await runtime.emit("turn_start");
    await vi.waitFor(() => expect(runtime.context.statuses.get("usage")).toBe("agy gemini 5h:94%"));
    const started = Promise.withResolvers<() => void>();
    execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      started.resolve(() => callback(null, JSON.stringify(usage(0.12))));
      return {};
    });
    const pending = runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    const finish = await started.promise;
    registration.baseUrl = "https://openrouter.ai";
    finish();
    await pending;
    expect(runtime.context.statuses.get("usage")).toBeUndefined();
  } finally {
    await runtime.close();
  }
});

test("a configured CLI report must still match its registration when the menu reopens", async () => {
  const alias = { ...openRouterModel, provider: "antigravity" };
  const runtime = await usageApiRuntime({ model: alias, mode: "rpc" });
  try {
    const registration = { baseUrl: "https://cli.example.com" };
    Object.assign(runtime.currentModel, openRouterModel);
    Object.assign(runtime.ctx.modelRegistry, {
      getProvider: (id: string) => (id === alias.provider ? registration : undefined),
    });
    setCliUsage(0.94);
    const choices = ["View another configured provider…", "antigravity", "Close"];
    const screens: string[] = [];
    runtime.ctx.ui.select = async (title) => {
      screens.push(title);
      return choices.shift();
    };
    runtime.onAuth(async () => {
      if (execFile.mock.calls.length) registration.baseUrl = "https://openrouter.ai";
    });
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(registration.baseUrl).toBe("https://openrouter.ai");
    expect(screens.at(-1)).not.toContain("94% left");
    expect(screens.at(-1)).toContain("account changed");
  } finally {
    await runtime.close();
  }
});

test.each(["menu", "countdown", "replacement"])("stale %s invalidates only its registration", async (phase) => {
  const alias = { ...openRouterModel, provider: "antigravity" };
  const runtime = await usageApiRuntime({ model: alias, mode: "rpc" });
  vi.useFakeTimers();
  try {
    const registration = { baseUrl: "https://cli.example.com" };
    Object.assign(runtime.currentModel, alias);
    Object.assign(runtime.ctx.modelRegistry, { getProvider: () => registration });
    setCliUsage(0.94, new Date(Date.now() + 120_000).toISOString());
    runtime.ctx.ui.select = async () => {
      expect(await runtime.query({ refresh: true })).toMatchObject({ status: "ready" });
      runtime.changes.length = 0;
      if (phase === "replacement") {
        registration.baseUrl = "https://new.example.com";
        setCliUsage(0.12);
        expect(await runtime.query({ refresh: true })).toMatchObject({ status: "ready" });
      } else if (phase === "menu") registration.baseUrl = "https://openrouter.ai";
      return "Close";
    };
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    if (phase === "countdown") {
      registration.baseUrl = "https://openrouter.ai";
      await vi.advanceTimersByTimeAsync(60_000);
    }
    expect(runtime.context.statuses.get("usage")).toBeUndefined();
    expect(runtime.changes.map((event) => event.reason)).toEqual(
      phase === "replacement" ? ["invalidated", "updated"] : ["invalidated"],
    );
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("a registration change during a status check invalidates a completed API refresh", async () => {
  const alias = { ...openRouterModel, provider: "antigravity" };
  const runtime = await usageApiRuntime({ model: alias, mode: "rpc" });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, alias);
    const registration = { baseUrl: "https://cli.example.com" };
    Object.assign(runtime.ctx.modelRegistry, { getProvider: () => registration });
    setCliUsage(0.94);
    expect(await runtime.query({ refresh: true })).toMatchObject({ status: "ready" });
    runtime.changes.length = 0;
    execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      registration.baseUrl = "https://openrouter.ai";
      callback(null, JSON.stringify(usage(0.12)));
      return {};
    });
    await runtime.emit("turn_start");
    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.changes).toMatchObject([{ providerId: "antigravity", reason: "invalidated" }]);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test.each(["success", "failure"])("a late API result preserves the replacement status %s", async (result) => {
  const runtime = await usageApiRuntime({ model, mode: "rpc" });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, model);
    const registration = { baseUrl: "https://cli.example.com" };
    Object.assign(runtime.ctx.modelRegistry, { getProvider: () => registration });
    vi.setSystemTime(new Date("2026-12-26T00:00:00Z"));
    setCliUsage(0.12, new Date(Date.now() + 120_000).toISOString());
    const started = Promise.withResolvers<() => void>();
    execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      started.resolve(() => callback(null, JSON.stringify(usage(0.94))));
      return {};
    });
    const pending = runtime.query({ refresh: true });
    const finish = await started.promise;
    registration.baseUrl = "https://replacement.example.com";
    if (result === "failure") {
      execFile.mockImplementationOnce((_file, _args, _options, callback) => {
        callback(new Error("login expired"));
        return {};
      });
    }
    await runtime.emit("turn_start");
    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.context.statuses.get("usage")).toContain(result === "success" ? "12% ↻ 2m" : "Failed to run agy");
    runtime.changes.length = 0;
    finish();
    expect(await pending).toMatchObject({ status: "unavailable", reason: "stale-context" });
    if (result === "success") {
      await vi.advanceTimersByTimeAsync(60_000);
      expect(runtime.context.statuses.get("usage")).toBe("agy gemini 12% ↻ 1m");
    } else {
      expect(await runtime.query({ refresh: true })).toMatchObject({ reason: "query-failed" });
    }
    expect(runtime.changes).toHaveLength(0);
    expect(execFile).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("an API waiter cannot invalidate a later presentation under another registration", async () => {
  const runtime = await usageApiRuntime({ model, mode: "rpc" });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, model);
    const registration = { baseUrl: "https://cli.example.com" };
    Object.assign(runtime.ctx.modelRegistry, { getProvider: () => registration });
    setCliUsage(0.12, new Date(Date.now() + 120_000).toISOString());
    const started = Promise.withResolvers<() => void>();
    execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      started.resolve(() => callback(null, JSON.stringify(usage(0.94))));
      return {};
    });
    await runtime.emit("turn_start");
    const finish = await started.promise;
    const pending = runtime.query({ refresh: true });
    await vi.advanceTimersByTimeAsync(0);
    registration.baseUrl = "https://replacement.example.com";
    await runtime.emit("turn_start");
    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.context.statuses.get("usage")).toContain("12% ↻ 2m");
    finish();
    expect(await pending).toMatchObject({ reason: "stale-context" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 12% ↻ 1m");
    expect(execFile).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("a registration change during a CLI refresh invalidates the request without failure backoff", async () => {
  const alias = { ...openRouterModel, provider: "antigravity" };
  const runtime = await usageApiRuntime({ model: alias });
  try {
    const registration = { baseUrl: "https://cli.example.com" };
    Object.assign(runtime.ctx.modelRegistry, {
      getProvider: (id: string) => (id === alias.provider ? registration : undefined),
    });
    setCliUsage(0.12);
    const started = Promise.withResolvers<() => void>();
    execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      started.resolve(() => callback(null, JSON.stringify(usage(0.94))));
      return {};
    });
    const pending = runtime.query({ refresh: true });
    const finish = await started.promise;
    registration.baseUrl = "https://openrouter.ai";
    finish();
    expect(await pending).toMatchObject({ status: "unavailable", reason: "stale-context" });
    expect(runtime.changes).toMatchObject([{ providerId: "antigravity", reason: "invalidated" }]);
    registration.baseUrl = "https://cli.example.com";
    expect(await runtime.query({ refresh: true })).toMatchObject({
      status: "ready",
      report: { buckets: [{ remaining: 12 }] },
    });
    expect(execFile).toHaveBeenCalledTimes(2);
  } finally {
    await runtime.close();
  }
});

test.each([
  { countdown: "", template: "{provider} {windows}" },
  { countdown: "{value}", template: "{provider} {windows}" },
  { countdown: "{window}:{value}", template: "{provider} {windows}" },
  { countdown: "", template: "{provider}" },
])("updates hidden resets once at expiry: %j", async ({ countdown, template }) => {
  const runtime = await usageApiRuntime({ model, mode: "rpc" });
  try {
    Object.assign(runtime.currentModel, model);
    writeFileSync(
      join(runtime.directory, "pi-usage.json"),
      JSON.stringify({ statuslineDisplay: { countdown, template } }),
    );
    await runtime.settings.reload();
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-26T00:00:00Z"));
    setCliUsage(0.94, new Date(Date.now() + 90_000).toISOString());
    runtime.ctx.ui.select = async () => "Close";
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    const repaint = vi.spyOn(runtime.ctx.ui, "setStatus");
    setCliUsage(0.12);
    await vi.advanceTimersByTimeAsync(89_999);
    expect(repaint).not.toHaveBeenCalled();
    expect(execFile).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    const providerOnly = template === "{provider}";
    expect(runtime.context.statuses.get("usage")).toBe(providerOnly ? "agy" : "agy gemini 5h:12%");
    repaint.mockClear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(repaint).not.toHaveBeenCalled();
    expect(execFile).toHaveBeenCalledTimes(providerOnly ? 1 : 2);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("a quota reset keeps the open menu and its next action current", async () => {
  const runtime = await usageApiRuntime({ model, mode: "rpc" });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, model);
    setCliUsage(0.94, new Date(Date.now() + 90_000).toISOString());
    const screens: string[] = [];
    runtime.ctx.ui.select = async (title) => {
      screens.push(title);
      if (screens.length > 1) return "Close";
      setCliUsage(0.12);
      await vi.advanceTimersByTimeAsync(90_000);
      expect(runtime.context.statuses.get("usage")).toBe("agy gemini 5h:12%");
      setCliUsage(0.23);
      return "Refresh current usage";
    };
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(screens).toHaveLength(2);
    expect(screens[1]).toContain("23% left");
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 5h:23%");
    expect(execFile).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("an explicit menu refresh supersedes a pending reset check", async () => {
  const runtime = await usageApiRuntime({ model, mode: "rpc" });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, model);
    setCliUsage(0.94, new Date(Date.now() + 90_000).toISOString());
    const screens: string[] = [];
    let cancelled = false;
    runtime.ctx.ui.select = async (title) => {
      screens.push(title);
      if (screens.length > 1) return "Close";
      execFile.mockImplementationOnce((_file, _args, options, callback) => {
        options.signal.addEventListener("abort", () => {
          cancelled = true;
          callback(options.signal.reason);
        });
        return {};
      });
      await vi.advanceTimersByTimeAsync(90_000);
      expect(runtime.context.statuses.get("usage")).toBe("checking");
      setCliUsage(0.23);
      return "Refresh current usage";
    };
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(cancelled).toBe(true);
    expect(screens[1]).toContain("23% left");
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 5h:23%");
    expect(execFile).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("cancelling a manual replacement of a reset check cannot restore the expired menu quota", async () => {
  const runtime = await usageApiRuntime({ model, mode: "tui" });
  const tui = createTuiHarness({ width: 120, rows: 40 });
  const screens: string[] = [];
  const manualStarted = Promise.withResolvers<void>();
  let aborted = 0;
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, model);
    setCliUsage(0.94, new Date(Date.now() + 90_000).toISOString());
    const custom: typeof tui.custom = async (factory, options) => {
      const running = tui.custom(factory, options);
      await tui.waitForOpen();
      const frame = tui.render().join("\n");
      if (frame.includes("Provider usage")) {
        screens.push(frame);
        if (screens.length === 1) {
          execFile.mockImplementation((_file, _args, options, callback) => {
            options.signal.addEventListener("abort", () => {
              aborted++;
              callback(options.signal.reason);
            });
            if (execFile.mock.calls.length === 3) manualStarted.resolve();
            return {};
          });
          await vi.advanceTimersByTimeAsync(90_000);
          tui.press("tui.select.confirm");
        } else tui.press("ctrl+c");
      } else if (frame.includes("Refreshing current usage")) {
        await manualStarted.promise;
        tui.press("ctrl+c");
      }
      return running;
    };
    Object.assign(runtime.ctx.ui, { custom });
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(aborted).toBe(2);
    expect(screens[0]).toContain("94% left");
    expect(screens[1]).not.toContain("94% left");
    expect(screens[1]).toContain("quota window reset");
    expect(runtime.context.statuses.get("usage")).toBeUndefined();
    setCliUsage(0.12);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 5h:12%");
    expect(execFile).toHaveBeenCalledTimes(4);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test.each(["on time", "late"])("a countdown refreshes only when the reset is reached: %s", async (timing) => {
  const runtime = await usageApiRuntime({ model, mode: "rpc" });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, model);
    vi.setSystemTime(new Date("2026-12-26T00:00:00Z"));
    const reset = new Date(Date.now() + 150_000).toISOString();
    setCliUsage(0.94, reset);
    await runtime.emit("turn_start");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 94% ↻ 2m");
    expect(execFile).toHaveBeenCalledTimes(1);
    setCliUsage(0.12, reset);
    if (timing === "late") {
      vi.setSystemTime(Date.now() + 60_000);
      await vi.advanceTimersByTimeAsync(60_000);
    } else {
      await vi.advanceTimersByTimeAsync(89_999);
      expect(execFile).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
    }
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 5h:12%");
    await vi.advanceTimersByTimeAsync(120_000);
    expect(execFile).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test.each([usage(0.94), { status: "ERROR" }])("refresh ignores an unverified bridge record: %j", async (record) => {
  const runtime = await usageApiRuntime({ model });
  try {
    const dir = join(runtime.directory, "antigravity-bridge");
    mkdirSync(dir);
    writeFileSync(join(dir, "usage-cache.json"), JSON.stringify({ savedAt: Date.now(), raw: JSON.stringify(record) }));
    setCliUsage(0.12);
    expect(await runtime.query({ refresh: true })).toMatchObject({
      status: "ready",
      source: "refresh",
      report: { buckets: [{ remaining: 12 }] },
    });
    expect(await runtime.query()).toMatchObject({ status: "unavailable", reason: "cache-miss" });
    expect(execFile).toHaveBeenCalledTimes(1);
    expect(execFile).toHaveBeenCalledWith(
      mockAgy,
      ["usage", "--json"],
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      expect.any(Function),
    );
  } finally {
    await runtime.close();
  }
});

test.each(["Refresh current usage", "View all configured providers…"])("%s clears stale usage", async (action) => {
  const runtime = await usageApiRuntime({ model, mode: "rpc" });
  try {
    Object.assign(runtime.currentModel, model);
    setCliUsage(0.94);
    const screens: string[] = [];
    runtime.ctx.ui.select = async (title) => {
      screens.push(title);
      if (screens.length > 1) return "Close";
      execFile.mockImplementationOnce((_file, _args, _options, callback) => {
        callback(new Error("private stderr"));
        return {};
      });
      return action;
    };
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(screens[0]).toContain("94% left");
    expect(screens[1]).toContain("Failed to run agy usage");
    expect(screens[1]).toContain("1.5.22");
    expect(execFile.mock.calls.map((call) => call[1])).toEqual([
      ["usage", "--json"],
      ["usage", "--json"],
    ]);
    expect(screens[1]).not.toContain("private stderr");
    expect(screens[1]).not.toContain("94% left");
    expect(runtime.context.statuses.get("usage")).toContain("usage err: Failed to run agy");
    expect(execFile).toHaveBeenCalledTimes(2);
  } finally {
    await runtime.close();
  }
});

test.each(["success", "failure"])("all providers keeps a reset %s during subscription checks", async (result) => {
  const runtime = await usageApiRuntime({
    mode: "rpc",
    model: { id: "gpt", name: "GPT", provider: "openai", baseUrl: "https://api.openai.com/v1" },
  });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, model);
    vi.setSystemTime(new Date("2026-12-26T00:00:00Z"));
    setCliUsage(0.94, new Date(Date.now() + 2_000).toISOString());
    const screens: string[] = [];
    runtime.ctx.ui.select = async (title) => {
      screens.push(title);
      return screens.length === 1 ? "View all configured providers…" : "Close";
    };
    runtime.onAuth(async () => {
      if (execFile.mock.calls.length !== 2) return;
      if (result === "success") setCliUsage(0.12);
      else {
        execFile.mockImplementationOnce((_file, _args, _options, callback) => {
          callback(new Error("login expired"));
          return {};
        });
      }
      await vi.advanceTimersByTimeAsync(2_000);
    });
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(execFile).toHaveBeenCalledTimes(3);
    const expected = result === "success" ? "12%" : "Failed to run agy";
    expect(runtime.context.statuses.get("usage")).toContain(expected);
    expect(screens.at(-1)).toContain(expected);
    expect(screens.at(-1)).not.toContain("94% left");
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test.each(["all", "another"])("viewing %s refreshes the current CLI login and its countdown", async (view) => {
  const runtime = await usageApiRuntime({ mode: "rpc" });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, model);
    const reset = new Date(Date.now() + 120_000).toISOString();
    setCliUsage(0.94, reset);
    const choices =
      view === "all"
        ? ["View all configured providers…", "Close"]
        : ["View another configured provider…", "openrouter", "Close"];
    const screens: string[] = [];
    runtime.ctx.ui.select = async (title) => {
      screens.push(title);
      setCliUsage(0.12, reset);
      return choices.shift();
    };
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(screens[0]).toContain("94% left");
    expect(screens.at(-1)).toContain(view === "all" ? "12% left" : "75.00");
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 12% ↻ 2m");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 12% ↻ 1m");
    expect(execFile).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test.each([
  ["all", "current"],
  ["another", "current"],
  ["all", "configured"],
  ["another", "configured"],
])("cancelling a later %s check keeps the new %s Antigravity result", async (view, role) => {
  const isCurrent = role === "current";
  const runtime = await usageApiRuntime({
    mode: "tui",
    model: isCurrent ? { id: "gpt", name: "GPT", provider: "openai", baseUrl: "https://api.openai.com/v1" } : model,
  });
  const tui = createTuiHarness({ width: 120, rows: 40 });
  const screens: string[] = [];
  const pendingAuth = Promise.withResolvers<void>();
  let cancelled = false;
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, isCurrent ? model : openRouterModel);
    const reset = new Date(Date.now() + 120_000).toISOString();
    setCliUsage(0.94, reset);
    const custom: typeof tui.custom = async (factory, options) => {
      const running = tui.custom(factory, options);
      await tui.waitForOpen();
      const frame = tui.render().join("\n");
      if (frame.includes("Provider usage")) {
        screens.push(frame);
        if (!isCurrent && screens.length === 1) {
          tui.press("tui.select.down");
          tui.press("tui.select.down");
          tui.press("tui.select.confirm");
        } else if (screens.length === (isCurrent ? 1 : 2)) {
          if (view === "all") {
            setCliUsage(0.12, reset);
          } else {
            execFile.mockImplementationOnce((_file, _args, _options, callback) => {
              callback(new Error("login expired"));
              return {};
            });
          }
          if (isCurrent) {
            tui.press("tui.select.down");
            tui.press("tui.select.down");
          }
          if (view === "all") tui.press("tui.select.down");
          tui.press("tui.select.confirm");
        } else tui.press("ctrl+c");
      } else if (frame.includes("Select a configured provider")) {
        tui.press("tui.select.confirm");
      } else if (isCurrent && frame.includes("Revalidating current usage")) {
        runtime.onAuth(() => pendingAuth.promise);
      } else if (frame.includes("Revalidating") && (isCurrent || screens.length === 2)) {
        tui.press("ctrl+c");
        cancelled = true;
      }
      return running;
    };
    Object.assign(runtime.ctx.ui, { custom });
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(cancelled).toBe(true);
    expect(execFile).toHaveBeenCalledTimes(2);
    expect(screens.at(-2)).toContain("94% left");
    expect(screens.at(-1)).not.toContain("94% left");
    expect(screens.at(-1)).toContain(view === "all" ? "12% left" : "Failed to run agy");
    await vi.advanceTimersByTimeAsync(60_000);
    if (isCurrent) {
      expect(runtime.context.statuses.get("usage")).toContain(view === "all" ? "12% ↻ 1m" : "Failed to run agy");
    } else {
      expect(runtime.context.statuses.get("usage")).toContain("75.00");
    }
  } finally {
    pendingAuth.resolve();
    vi.useRealTimers();
    tui.dispose();
    await runtime.close();
  }
});

test.each(["all", "another"])("the %s provider view finds listed CLI models without Pi auth", async (view) => {
  const runtime = await usageApiRuntime({ mode: "rpc", model });
  try {
    Object.assign(runtime.currentModel, openRouterModel);
    Object.assign(runtime.ctx.modelRegistry, {
      getAvailable: () => [runtime.currentModel],
      getProviderAuthStatus: (id: string) => ({ configured: id === "openrouter" }),
    });
    setCliUsage(0.12);
    const choices =
      view === "all"
        ? ["View all configured providers…", "Close"]
        : ["View another configured provider…", "antigravity", "Close"];
    const screens: string[] = [];
    runtime.ctx.ui.select = async (title) => {
      screens.push(title);
      return choices.shift();
    };
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(screens.at(-1)).toContain("12% left");
    expect(execFile).toHaveBeenCalledTimes(1);
  } finally {
    await runtime.close();
  }
});

test.each(["scheduled refresh", "quota reset"])("a %s timeout stops idle polling until a new turn", async (trigger) => {
  const runtime = await usageApiRuntime({ model, mode: "rpc" });
  vi.useFakeTimers();
  try {
    Object.assign(runtime.currentModel, model);
    vi.setSystemTime(new Date("2026-12-26T00:00:00Z"));
    const reset = trigger === "quota reset" ? new Date(Date.now() + 60_000).toISOString() : undefined;
    setCliUsage(0.94, reset);
    runtime.ctx.ui.select = async () => {
      execFile.mockImplementationOnce((_file, _args, _options, callback) => {
        callback(Object.assign(new Error("timed out"), { killed: true, signal: "SIGTERM" }));
        return {};
      });
      await vi.advanceTimersByTimeAsync(reset ? 60_000 : 300_000);
      return "Close";
    };
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(runtime.context.statuses.get("usage")).toContain("usage err: Failed to run agy");
    expect(execFile).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(execFile).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);

    setCliUsage(0.12, new Date(Date.now() + 600_000).toISOString());
    await runtime.emit("turn_start");
    await vi.advanceTimersByTimeAsync(0);
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 12% ↻ 10m");
    expect(vi.getTimerCount()).toBe(2);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(execFile).toHaveBeenCalledTimes(4);
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 12% ↻ 5m");
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("a scheduled status refresh can retry during API failure backoff", async () => {
  const runtime = await usageApiRuntime({ mode: "rpc", model });
  try {
    Object.assign(runtime.currentModel, model);
    setCliUsage(0.94);
    vi.useFakeTimers();
    runtime.ctx.ui.select = async () => "Close";
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    await vi.advanceTimersByTimeAsync(290_000);
    execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      callback(new Error("Sign in at https://example.invalid/oauth"));
      return {};
    });
    expect(await runtime.query({ refresh: true })).toEqual({
      status: "unavailable",
      providerId: "antigravity",
      reason: "query-failed",
    });
    setCliUsage(0.12);
    expect(await runtime.query({ refresh: true })).toMatchObject({ reason: "query-failed" });
    expect(execFile).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(runtime.context.statuses.get("usage")).toBe("agy gemini 5h:12%");
    expect(execFile).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
    await runtime.close();
  }
});

test("manual refresh retries the current CLI login during failure backoff", async () => {
  const runtime = await usageApiRuntime({ mode: "rpc", model });
  try {
    Object.assign(runtime.currentModel, model);
    setCliUsage(0.12);
    execFile.mockImplementationOnce((_file, _args, _options, callback) => {
      callback(new Error("login expired"));
      return {};
    });
    const screens: string[] = [];
    runtime.ctx.ui.select = async (title) => {
      screens.push(title);
      return screens.length === 2 ? "Refresh current usage" : "Close";
    };
    const command = runtime.mock.commands.get("usage");
    await command?.handler("", runtime.ctx);
    await command?.handler("", runtime.ctx);
    expect(screens[0]).toContain("Failed to run agy");
    expect(screens[1]).toContain("Failed to run agy");
    expect(screens[2]).toContain("12% left");
    expect(execFile).toHaveBeenCalledTimes(2);
  } finally {
    await runtime.close();
  }
});

test("a new turn reads the current agy login even when the Pi model has not changed", async () => {
  const runtime = await usageApiRuntime({ model, mode: "rpc" });
  try {
    Object.assign(runtime.currentModel, model);
    for (const percent of [94, 12]) {
      setCliUsage(percent / 100);
      await runtime.emit("turn_start");
      await vi.waitFor(() => expect(runtime.context.statuses.get("usage")).toBe(`agy gemini 5h:${percent}%`));
    }
    expect(execFile).toHaveBeenCalledTimes(2);
  } finally {
    await runtime.close();
  }
});
