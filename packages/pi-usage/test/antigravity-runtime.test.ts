import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { usageApiRuntime } from "./fixtures/usage-api-runtime.js";

const execFile = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile,
}));

const model = { id: "gemini", name: "Gemini", provider: "antigravity", baseUrl: "" };

function usage(fraction: number) {
  const buckets = [{ id: "gemini-5h", window: "5h", remaining_fraction: fraction }];
  return { command: { name: "usage", data: { groups: [{ name: "Gemini Models", buckets }] } } };
}

function setCliUsage(fraction: number) {
  vi.stubEnv("AGY_BIN", "mock-agy");
  execFile.mockImplementation((_file, _args, _options, callback) => {
    callback(null, JSON.stringify(usage(fraction)));
    return {};
  });
}

afterEach(() => {
  vi.unstubAllEnvs();
  execFile.mockReset();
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
      "mock-agy",
      ["--print", "/usage", "--output-format", "json", "--print-timeout", expect.stringMatching(/^\d+s$/)],
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
      expect.any(Function),
    );
  } finally {
    await runtime.close();
  }
});

test("Refresh current usage runs agy again and hides CLI diagnostics on failure", async () => {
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
      return "Refresh current usage";
    };
    await runtime.mock.commands.get("usage")?.handler("", runtime.ctx);
    expect(screens[0]).toContain("94% left");
    expect(screens[1]).toContain("Failed to run agy /usage");
    expect(screens[1]).not.toContain("private stderr");
    expect(screens[1]).not.toContain("94% left");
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
