import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { Server } from "node:net";
import { fileURLToPath } from "node:url";
import {
  contentText,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type ToolCall,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

function call(name: string, args: ToolCall["arguments"]) {
  return fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
}

function result({ messages }: TranscriptContext, name: string) {
  const last = messages.findLast((message) => message.role === "toolResult");
  assert.ok(last);
  assert.equal(last.toolName, name);
  const text = contentText(last.content, "");
  assert.equal(last.isError, false, text);
  return text;
}

function sent(context: TranscriptContext): string {
  const ack = JSON.parse(result(context, "subagent_send"));
  assert.equal(ack.accepted, true);
  return ack.requestId;
}

function requestId({ messages }: TranscriptContext, kind: string, body: string) {
  const message = messages
    .filter((item) => item.role === "user")
    .map((item) => contentText(item.content, ""))
    .find((text) => text.includes(`Message Type: ${kind}`));
  assert.ok(message?.includes(body), `Missing ${kind}: ${body}`);
  const id = message?.match(/Request ID: (\S+)/u)?.[1];
  assert.ok(id);
  return id;
}

export default function messagingProvider(pi: ExtensionAPI) {
  Server.prototype.listen = () => {
    throw new Error("Pi subagent messaging must not start a TCP listener");
  };
  const faux = fauxProvider({ provider: "messaging-test", models: [{ id: "fixture" }], tokensPerSecond: 0 });
  pi.registerProvider(faux.provider);
  if (process.env.PI_SUBAGENT_DEPTH) {
    writeFileSync("child.pid", String(process.pid));
    // Hold the turn after the answer until Pi has queued the next request from RPC.
    const steer = Promise.withResolvers<void>();
    pi.on("input", (event) => {
      if (event.source === "rpc" && event.streamingBehavior === "steer") setImmediate(steer.resolve);
    });
    pi.on("tool_result", async (event) => {
      if (event.toolName === "subagent_wait" && !event.isError) await steer.promise;
    });
    faux.setResponses([
      call("subagent_send", { message: "Which color?" }),
      (context) => call("subagent_wait", { requestId: sent(context) }),
      (context) => {
        assert.equal(result(context, "subagent_wait"), "blue");
        const id = requestId(context, "MAIN_AGENT_REQUEST", "Which shape?");
        return call("subagent_send", { requestId: id, message: "circle" });
      },
      (context) => {
        sent(context);
        return fauxAssistantMessage("green");
      },
    ]);
    return;
  }

  let jobId: string;
  let sentId: string;
  const wait = () => call("subagent_wait", { jobId });
  const finish = (context: TranscriptContext) => {
    const job = JSON.parse(result(context, "subagent_wait"));
    assert.equal(job.jobId, jobId);
    if (!job.interrupted) assert.equal(job.state, "completed", JSON.stringify(job));
    assert.equal(requestId(context, "SUBAGENT_RESPONSE", "circle"), sentId);
    return job.interrupted ? wait() : fauxAssistantMessage(`Child completed: ${job.result}`);
  };
  faux.setResponses([
    call("subagent_spawn", {
      task: "Exchange messages.",
      timeout: 2,
      extensions: [{ path: fileURLToPath(import.meta.url), tools: [] }],
    }),
    (context) => {
      jobId = JSON.parse(result(context, "subagent_spawn")).jobId;
      return wait();
    },
    (context) => {
      const job = JSON.parse(result(context, "subagent_wait"));
      assert.equal(job.reason, "subagent_message", JSON.stringify(job));
      const id = requestId(context, "SUBAGENT_REQUEST", "Which color?");
      return call("subagent_send", { requestId: id, message: "blue" });
    },
    (context) => {
      sent(context);
      return call("subagent_send", { recipient: jobId, message: "Which shape?" });
    },
    (context) => {
      sentId = sent(context);
      return wait();
    },
    // The reply can interrupt the first wait, or the job can already be complete.
    finish,
    finish,
  ]);
}
