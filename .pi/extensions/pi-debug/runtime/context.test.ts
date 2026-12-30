import assert from "node:assert/strict";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import { type ExtensionAPI, type ExtensionContext, SessionManager } from "@earendil-works/pi-coding-agent";
import { test } from "vitest";
import { createContextMeter } from "./insights.js";

function setup() {
  let start: (event: unknown) => void;
  const meter = createContextMeter({
    on(name: string, handler: typeof start) {
      assert.equal(name, "before_agent_start");
      start = handler;
    },
  } as unknown as ExtensionAPI);
  return { ...meter, start: (event: unknown) => start(event) };
}

function context(fields: Partial<ExtensionContext>) {
  return fields as ExtensionContext;
}

const unavailable = { bytes: null, estimatedTokens: null };
const empty = { bytes: 0, estimatedTokens: 0 };

test("measures UTF-8 prompt inputs at the hook without retaining prompt options or assuming billable usage", () => {
  const meter = setup();
  const options = {
    skills: [
      { name: "é", description: "界", filePath: "a", disableModelInvocation: false },
      { name: "private", description: "excluded", filePath: "/private", disableModelInvocation: true },
    ],
    sections: { extension: "💡" },
    promptGuidelines: ["é"],
    contextFiles: [{ path: "/private", content: "private" }],
  };
  meter.start({ systemPromptOptions: options, prompt: "private", systemPrompt: "private" });
  options.skills[0].description = "changed";
  options.sections.extension = "changed";
  const ctx = context({ getSystemPrompt: () => "💡界é" });
  const report = meter.read(ctx);
  assert.deepEqual(report.systemPrompt, { bytes: 9, estimatedTokens: 3 });
  assert.deepEqual(report.skills, { bytes: 6, estimatedTokens: 2 });
  assert.deepEqual(report.extensionInstructions, { bytes: 6, estimatedTokens: 2 });
  assert.deepEqual(report.toolDefinitions, unavailable);
  assert.match(report.heuristic, /not billable/);
  assert.match(report.overlap, /overlap/);
  assert.doesNotMatch(JSON.stringify(report), /private|changed|💡|界|é/);
  meter.reset();
  assert.deepEqual(meter.read(ctx).skills, unavailable);
  assert.deepEqual(meter.read(ctx).extensionInstructions, unavailable);
  assert.deepEqual(meter.read(ctx).systemPrompt, report.systemPrompt);
});

test("counts selected visible tool rules once, excluding hidden, inactive and overridden rules", () => {
  const meter = setup();
  const options = {
    selectedTools: ["read", "private"],
    hiddenTools: ["private"],
    toolGuidelines: { read: ["  開啟  ", "開啟", "same"], private: ["private"], other: ["hidden"] },
    sections: {},
    promptGuidelines: ["same"],
    skills: [],
  };
  meter.start({ systemPromptOptions: options });
  assert.equal(meter.read(context({})).extensionInstructions.bytes, 10);
  meter.start({ systemPromptOptions: { ...options, customPrompt: "instead" } });
  assert.equal(meter.read(context({})).extensionInstructions.bytes, 0);
});

test("measures projected chat and tool text separately, replays declarations and ignores hidden metadata", () => {
  const meter = setup();
  const sessionManager = SessionManager.inMemory();
  const ctx = context({ sessionManager });
  const declaration = { name: "new", description: "private 🛠", parameters: { type: "object" } };
  sessionManager.appendMessage({
    role: "system",
    content: "private",
    toolsAdded: [{ ...declaration, name: "old" }],
    timestamp: 1,
  });
  const user = sessionManager.appendMessage({ role: "user", content: "private", timestamp: 2 });
  sessionManager.appendContextEdit(user, { content: "é" });
  sessionManager.appendMessage({
    role: "system",
    content: "",
    toolsRemoved: [{ name: "old" }],
    toolsAdded: [declaration],
    timestamp: 3,
  });
  sessionManager.appendMessage(
    fauxAssistantMessage([fauxText("界"), fauxThinking("private"), fauxToolCall("new", { input: "private" })]),
  );
  const result = sessionManager.appendMessage({
    role: "toolResult",
    toolCallId: "1",
    toolName: "new",
    isError: false,
    timestamp: 4,
    content: [fauxText("💡"), { type: "image", data: "private", mimeType: "image/png" }],
    details: { key: "private" },
  });
  const report = meter.read(ctx);
  const bytes = Buffer.byteLength(JSON.stringify(declaration));
  assert.deepEqual(report.toolDefinitions, { bytes, estimatedTokens: Math.ceil(bytes / 4) });
  assert.deepEqual(report.chatHistory, { bytes: 5, estimatedTokens: 2 });
  assert.deepEqual(report.toolOutputs, { bytes: 4, estimatedTokens: 1 });
  assert.doesNotMatch(JSON.stringify(report), /private|💡|界|é|🛠/);
  sessionManager.appendContextEdit(result, null);
  assert.deepEqual(meter.read(ctx).toolOutputs, empty);
});

test("distinguishes missing or replaced evidence from measured empty input and never returns raw errors", () => {
  const meter = setup();
  const sessionManager = SessionManager.inMemory();
  const ctx = context({ sessionManager, getSystemPrompt: () => "" });
  const options = { skills: [], sections: {}, promptGuidelines: [] };
  meter.start({ systemPromptOptions: options });
  const report = meter.read(ctx);
  assert.deepEqual(report.systemPrompt, empty);
  assert.deepEqual(report.skills, empty);
  assert.deepEqual(report.extensionInstructions, empty);
  assert.deepEqual(report.chatHistory, empty);
  assert.deepEqual(report.toolOutputs, empty);
  assert.deepEqual(report.toolDefinitions, unavailable);
  meter.start({ systemPromptOptions: { ...options, forceSystemPrompt: "private" } });
  assert.deepEqual(meter.read(ctx).skills, unavailable);
  meter.start({ systemPromptOptions: options });
  meter.start({});
  assert.deepEqual(meter.read(ctx).extensionInstructions, unavailable);
  const broken = meter.read(
    context({
      getSystemPrompt() {
        throw new Error("private");
      },
    }),
  );
  assert.deepEqual(broken.systemPrompt, unavailable);
  assert.deepEqual(broken.chatHistory, unavailable);
  assert.deepEqual(broken.toolOutputs, unavailable);
  assert.doesNotMatch(JSON.stringify(broken), /private/);
});
