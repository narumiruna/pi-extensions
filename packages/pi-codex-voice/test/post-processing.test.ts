import type { Api, Context, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { expect, test, vi } from "vitest";
import { postProcess } from "../src/post-processing/core.js";
import { getContext } from "../src/post-processing/pi-context.js";
import { availableModels, createGenerator, modelRef } from "../src/post-processing/pi-model.js";

const model = { provider: "chosen", id: "team/model", reasoning: true } as Model<Api>;
const other = { ...model, provider: "other" };
const ref = "chosen/team/model";
const request = { text: "Codex Voice for Py", prompt: "Fix names.", signal: new AbortController().signal };

function message(role: string, content: unknown) {
  return { type: "message", message: { role, content } };
}

function text(value: string) {
  return { type: "text", text: value };
}

function setup(branch: unknown[] = []) {
  const result = vi.fn<() => Promise<unknown>>().mockResolvedValue({
    stopReason: "stop",
    content: [{ type: "thinking", thinking: "private" }, text("Codex Voice for Pi")],
  });
  const streamSimple = vi.fn((_model: Model<Api>, _context: Context, _options: SimpleStreamOptions) => ({ result }));
  const getAvailable = vi.fn(() => [other, model]);
  const ctx = {
    cwd: "/private/path/example",
    sessionManager: { getBranch: () => branch, getEntries: () => [message("user", "other branch")] },
    modelRegistry: { getAvailable, streamSimple },
    scopedModels: [],
    model: other,
    thinkingLevel: "medium",
  } as unknown as ExtensionContext;
  return { ctx, getAvailable, streamSimple, result };
}

test("sends only the current directory name and four visible branch messages in an isolated request", async () => {
  const { ctx, streamSimple, result } = setup([
    message("user", "too old"),
    message("user", "The project is called Pi."),
    message("assistant", [{ type: "thinking", thinking: "secret" }, text("Codex Voice"), { type: "toolCall" }]),
    message("toolResult", [text("command output")]),
    message("user", [text("Thinking"), { type: "image", data: "image bytes" }, text("level")]),
    message("assistant", [text("OK")]),
    message("system", "system prompt"),
    message("assistant", [{ type: "thinking", thinking: "hidden" }]),
    message("user", [{ type: "image", data: "image only" }]),
    message("user", "   "),
    { type: "custom_message", content: "extension message" },
  ]);
  const context = getContext(ctx, "recent");
  const generate = createGenerator(ctx, ref, "off");
  await expect(postProcess({ ...request, context }, generate)).resolves.toBe("Codex Voice for Pi");
  expect(streamSimple).toHaveBeenCalledExactlyOnceWith(
    model,
    {
      systemPrompt: expect.stringContaining(request.prompt),
      messages: [
        {
          role: "user",
          content: JSON.stringify({
            context:
              "Directory: example\nuser: The project is called Pi.\nassistant: Codex Voice\nuser: Thinking\nlevel\nassistant: OK",
            text: request.text,
          }),
          timestamp: expect.any(Number),
        },
      ],
    },
    { signal: request.signal },
  );
  expect(streamSimple.mock.calls[0][1].systemPrompt).not.toContain("Codex Voice");
  expect(result).toHaveBeenCalledOnce();
  expect(ctx.model).toBe(other);
  expect(ctx.thinkingLevel).toBe("medium");
});

test("keeps empty text blocks between visible parts but skips empty messages", () => {
  const { ctx } = setup([
    message("user", "你好"),
    message("user", ""),
    message("assistant", [text("A"), text(""), { type: "thinking", thinking: "private" }, text("B")]),
  ]);
  expect(getContext(ctx, "recent")).toBe("Directory: example\nuser: 你好\nassistant: A\n\nB");
});

test("None reads neither the working directory nor the session", () => {
  const fail = () => {
    throw new Error("unexpected context access");
  };
  const ctx = new Proxy({} as ExtensionContext, { get: fail });
  expect(getContext(ctx, "none")).toBeUndefined();
});

test("bounds all context to 2,000 code points, keeping the newest text and intact emoji", async () => {
  const { ctx, streamSimple } = setup([
    message("user", "discard me"),
    message("assistant", [text(`also old${"🐈".repeat(4_000)}`)]),
    message("user", "Latest: first.py"),
  ]);
  const context = getContext({ ...ctx, cwd: "C:\\private\\project" }, "recent");
  await postProcess({ ...request, context }, createGenerator(ctx, ref, "high"));
  const [, call, options] = streamSimple.mock.calls[0];
  const sent = JSON.parse(String(call.messages[0].content)).context;
  expect(Array.from(sent)).toHaveLength(2_000);
  expect(sent).toMatch(/^Directory: project\nassistant: 🐈+\nuser: Latest: first\.py$/u);
  expect(options).toEqual({ signal: request.signal, reasoning: "high" });
});

test("matches exact provider/model references and intersects scope with current availability", async () => {
  const { ctx, streamSimple, getAvailable } = setup();
  expect(modelRef(model)).toBe(ref);
  expect(availableModels(ctx)).toEqual([other, model]);
  const scoped = { ...ctx, scopedModels: [{ model: { ...model, name: "stale" } }, { model }] };
  expect(availableModels(scoped)).toEqual([model]);
  await expect(postProcess(request, createGenerator(scoped, modelRef(other), "off"))).rejects.toThrow();
  const generate = createGenerator(scoped, ref, "off");
  getAvailable.mockReturnValue([other]);
  expect(availableModels(scoped)).toEqual([]);
  await expect(postProcess(request, generate)).rejects.toThrow();
  expect(streamSimple).not.toHaveBeenCalled();
});

test("excludes virtual models that could route the transcript to a different provider", async () => {
  const { ctx, streamSimple, getAvailable } = setup();
  getAvailable.mockReturnValue([{ ...model, api: "pi-virtual" }, other]);
  expect(availableModels(ctx)).toEqual([other]);
  await expect(postProcess(request, createGenerator(ctx, ref, "off"))).rejects.toThrow();
  expect(streamSimple).not.toHaveBeenCalled();
});

test("does not silently clamp an unsupported thinking level, including Off", async () => {
  const { ctx, streamSimple, getAvailable } = setup();
  getAvailable.mockReturnValue([{ ...model, reasoning: false }]);
  await expect(postProcess(request, createGenerator(ctx, ref, "high"))).rejects.toThrow();
  getAvailable.mockReturnValue([{ ...model, thinkingLevelMap: { off: null } }]);
  await expect(postProcess(request, createGenerator(ctx, ref, "off"))).rejects.toThrow();
  expect(streamSimple).not.toHaveBeenCalled();
});

test.each(["length", "pending", "error", "toolUse", "aborted", "deferred"])(
  "rejects partial text on %s",
  async (stopReason) => {
    const { ctx, result } = setup();
    result.mockResolvedValue({ stopReason, content: [text("partial")] });
    await expect(postProcess(request, createGenerator(ctx, ref, "off"))).rejects.toThrow("Incomplete");
  },
);

test.each([
  { endTurn: false },
  { errorMessage: "private provider error" },
  { content: [{ type: "thinking", thinking: "private" }] },
  { content: [text("partial"), { type: "toolCall" }] },
  { content: [text("partial"), { type: "text" }] },
  { content: [text("unsafe\x00")] },
  { content: [text("x".repeat(32_768)), text("y".repeat(32_768))] },
])("rejects a failed, non-text or unsafe result even with a normal stop", async (invalid) => {
  const { ctx, result } = setup();
  result.mockResolvedValue({ stopReason: "stop", content: [text("partial")], ...invalid });
  await expect(postProcess(request, createGenerator(ctx, ref, "off"))).rejects.toThrow(/Incomplete|Expected|Invalid/);
});
