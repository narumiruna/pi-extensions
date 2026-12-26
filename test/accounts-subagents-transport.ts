import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { Socket } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { zstdDecompressSync } from "node:zlib";

// Node preloads this in both Pi processes. Neither an extension nor a replacement provider is needed.
export interface Script {
  target: { provider: string; model: string };
  work: string;
  forbidden: string[];
  switchParent: boolean;
  spawnAfterRefresh: boolean;
  cancelRefresh: boolean;
  renewedAccess?: string;
  accountsOnly: boolean;
  update?: object;
}

export interface Observation {
  child: boolean;
  model: string;
  identity?: string;
  codexAccount: string | null;
  leaked: boolean;
  readResult: boolean;
}

if (!process.env.PI_CODING_AGENT_DIR) throw new Error("Missing test directory");
const directory = process.env.PI_CODING_AGENT_DIR;
const script: Script = JSON.parse(readFileSync(join(directory, "script.json"), "utf8"));
const child = process.env.PI_SUBAGENT_DEPTH !== undefined;
let turn = 0;
let jobId: string | undefined;

function call(name: string, args: object) {
  return { type: "function_call", id: `fc_${turn}`, call_id: `call_${turn}`, name, arguments: JSON.stringify(args) };
}

async function nextItem(output: string | undefined) {
  if (child && turn === 1) {
    // Change the store only after the first real request, before Pi gets the tool call that forces another turn.
    if (script.cancelRefresh) {
      const signal = AbortSignal.timeout(3000);
      while (!existsSync(join(directory, "waiting"))) await delay(10, undefined, { signal });
    }
    if (script.update && !existsSync(join(directory, "grant"))) {
      const file = join(directory, "pi-accounts.json");
      const store = JSON.parse(readFileSync(file, "utf8"));
      store.providers[script.target.provider].accounts[script.work] = script.update;
      writeFileSync(`${file}.new`, JSON.stringify(store), { mode: 0o600 });
      renameSync(`${file}.new`, file);
    }
    if (script.switchParent) {
      const signal = AbortSignal.timeout(3_000);
      while (!existsSync(join(directory, "switched"))) await delay(10, undefined, { signal });
    }
    return call("read", { path: "example.txt" });
  }
  if (!child && !script.accountsOnly) {
    const step = script.spawnAfterRefresh && turn > 2 ? turn - 2 : turn;
    if (step === 1) return call("subagent_spawn", { ...script.target, task: "Read example.txt.", tools: ["read"] });
    if (step === 2 && output?.startsWith("{")) jobId = JSON.parse(output).jobId;
    if (jobId && script.cancelRefresh && turn === 2) {
      const signal = AbortSignal.timeout(3000);
      writeFileSync(join(directory, "waiting"), "");
      while (!existsSync(join(directory, "grant"))) await delay(10, undefined, { signal });
      return call("subagent_cancel", { jobId });
    }
    if (jobId && step === (script.switchParent ? 3 : 2)) return call("subagent_wait", { jobId });
  }
  const text = child ? "Synthetic child answer" : "Synthetic parent answer";
  return { type: "message", id: `msg_${turn}`, role: "assistant", content: [{ type: "output_text", text }] };
}

const mockFetch: typeof fetch = async (input, init) => {
  const request = new Request(input, init);
  if (script.renewedAccess && request.url.endsWith("/oauth/token")) {
    appendFileSync(join(directory, "grant"), child ? "child" : "parent");
    if (script.cancelRefresh) {
      const signal = AbortSignal.timeout(3000);
      while (!existsSync(join(directory, "cancelled"))) await delay(10, undefined, { signal });
    }
    return Response.json({ access_token: script.renewedAccess, refresh_token: "synthetic-rotated", expires_in: 3600 });
  }
  if (!request.url.endsWith("/responses")) throw new Error("Unexpected offline request");
  const body =
    request.headers.get("content-encoding") === "zstd"
      ? zstdDecompressSync(Buffer.from(await request.arrayBuffer())).toString()
      : await request.text();
  const { model, input: messages } = JSON.parse(body);
  const output = messages.at(-1)?.output;
  const visible = child ? body + JSON.stringify([process.argv, process.env]) : body;
  const observation: Observation = {
    child,
    model,
    identity: request.headers.get("authorization")?.match(/^Bearer synthetic-(\w+)(?:\.|$)/u)?.[1],
    codexAccount: request.headers.get("chatgpt-account-id"),
    leaked: script.forbidden.some((marker) => visible.includes(marker)),
    readResult: output === "example content",
  };
  appendFileSync(join(directory, "requests.jsonl"), `${JSON.stringify(observation)}\n`);
  turn++;
  const item = await nextItem(output);
  const events = [
    { type: "response.output_item.done", output_index: 0, item },
    { type: "response.completed", response: { id: `resp_${turn}`, status: "completed", output: [item] } },
  ];
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
};

// The CLI calls undici.install() at startup. Allow only loopback for child renewal tests.
Object.defineProperty(globalThis, "fetch", { get: () => mockFetch, set() {} });
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (this: Socket, ...args: Parameters<typeof connect>) {
  const options: unknown = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (
    child &&
    script.renewedAccess &&
    typeof options === "object" &&
    options &&
    "host" in options &&
    options.host === "127.0.0.1"
  )
    return connect.apply(this, args);
  throw new Error("Network disabled in offline Pi test");
} as typeof connect;
