import assert from "node:assert/strict";
import { once } from "node:events";
import net, { type Socket } from "node:net";
import { createHost, hostKind, memoryLinkPair, method, remote } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { afterEach, test, vi } from "vitest";
import { createBrokerClient } from "../src/child-communication-bridge.js";
import { connectMessaging, createMessagingServer } from "../src/chord-messaging.js";
import { MAX_ACTIVE_JOB_LIMIT } from "../src/job-limits.js";
import {
  type BrokerInboundMessage,
  type BrokerRequestOrigin,
  type IpcJob,
  MAX_FRAME_BYTES,
  MAX_MESSAGE_BYTES,
  MAX_MESSAGE_LINES,
  MAX_OUTSTANDING_REQUESTS,
  MessageBroker,
} from "../src/message-broker.js";
import type { BrokerCredentials } from "../src/types.js";

const brokers: MessageBroker[] = [];
const cleanup: Array<() => Promise<void>> = [];
const transports = ["tcp", "ipc"] as const;

async function ipcClient(job: IpcJob) {
  const [parent, child] = memoryLinkPair();
  const server = await createMessagingServer(job);
  cleanup.push(server.close);
  server.accept(parent);
  const client = await connectMessaging(child);
  cleanup.push(client.close);
  assert.ok(server.ready);
  return { client, child, parent };
}

async function setupTransport(
  transport: (typeof transports)[number],
  onMessage: (message: BrokerInboundMessage) => void,
) {
  if (transport === "tcp") {
    const { broker, credentials } = await setup(onMessage);
    return { broker, client: createBrokerClient(credentials) };
  }
  const broker = new MessageBroker({ onMessage });
  brokers.push(broker);
  const { client } = await ipcClient(broker.registerIpcJob({ jobId: "job_1", generation: 1 }));
  return { broker, client };
}

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((close) => close()));
  await Promise.all(brokers.splice(0).map((broker) => broker.shutdown()));
});

test.each(transports)("%s: authenticates a child request and preserves the first main response", async (transport) => {
  const messages: BrokerInboundMessage[] = [];
  const { broker, client } = await setupTransport(transport, (message) => messages.push(message));
  const sent = await client.send({ recipient: "main", message: "Which option?" }, undefined);
  assert.deepEqual(sent, { requestId: sent.requestId, accepted: true, duplicate: false });
  assert.deepEqual(messages[0], {
    kind: "request",
    requestId: sent.requestId,
    jobId: "job_1",
    message: "Which option?",
  });
  await assert.rejects(client.wait(sent.requestId, 0.5), /wait timed out/i);
  assert.deepEqual(broker.replyFromMain(sent.requestId, "Option A"), {
    requestId: sent.requestId,
    accepted: true,
    duplicate: false,
  });
  assert.deepEqual(broker.replyFromMain(sent.requestId, "Option B"), {
    requestId: sent.requestId,
    accepted: false,
    duplicate: true,
  });
  assert.equal(await client.wait(sent.requestId, undefined, undefined), "Option A");
  assert.equal(await client.wait(sent.requestId, undefined, undefined), "Option A");
});

test.each(transports)(
  "%s: accepts one child response to a main request and delivers it asynchronously",
  async (transport) => {
    const messages: BrokerInboundMessage[] = [];
    const { broker, client } = await setupTransport(transport, (message) => messages.push(message));
    const requested = broker.createMainRequest("job_1", "What did you find?");
    const response = await client.send({ requestId: requested.requestId, message: "Two race conditions." }, undefined);
    assert.deepEqual(response, {
      requestId: requested.requestId,
      accepted: true,
      duplicate: false,
    });
    assert.deepEqual(messages, [
      {
        kind: "response",
        requestId: requested.requestId,
        jobId: "job_1",
        message: "Two race conditions.",
      },
    ]);
    assert.deepEqual(await client.send({ requestId: requested.requestId, message: "replacement" }, undefined), {
      requestId: requested.requestId,
      accepted: false,
      duplicate: true,
    });
    await assert.rejects(() => client.wait(requested.requestId, 1, undefined), /unknown or expired/i);
  },
);

test.each(
  (["main", "child"] as const).flatMap((origin) =>
    (["main", "child"] as const).map((responder) => ({ origin, responder })),
  ),
)("authorizes responder $responder for a request from $origin", async ({ origin, responder }) => {
  const messages: BrokerInboundMessage[] = [];
  const { broker, credentials } = await setup((message) => messages.push(message));
  const client = createBrokerClient(credentials);
  const request =
    origin === "main"
      ? broker.createMainRequest("job_1", "Question")
      : await client.send({ recipient: "main", message: "Question" }, undefined);
  const respond = async (sender: BrokerRequestOrigin, message: string) =>
    sender === "main"
      ? broker.replyFromMain(request.requestId, message)
      : client.send({ requestId: request.requestId, message }, undefined);
  const authorized = origin === "main" ? "child" : "main";
  if (origin === responder) {
    await assert.rejects(() => respond(responder, "Unauthorized"), {
      name: "Error",
      message: "Unknown, expired, or unauthorized subagent request.",
    });
    assert.equal(
      messages.some(({ message }) => message === "Unauthorized"),
      false,
    );
  }
  assert.deepEqual(await respond(authorized, "Accepted"), {
    requestId: request.requestId,
    accepted: true,
    duplicate: false,
  });
  if (origin === "child") {
    assert.equal(await client.wait(request.requestId, undefined, undefined), "Accepted");
  } else {
    assert.deepEqual(messages, [
      { kind: "response", requestId: request.requestId, jobId: "job_1", message: "Accepted" },
    ]);
  }
});

test("wait timeout and cancellation stop only the child long poll", async () => {
  const { broker, credentials, observeNextFrame } = await setup(() => undefined);
  const client = createBrokerClient(credentials);
  const sent = await client.send({ recipient: "main", message: "Need a response" }, undefined);
  await assert.rejects(() => client.wait(sent.requestId, 1, undefined), /wait timed out/i);
  const controller = new AbortController();
  const waitFrame = observeNextFrame();
  const cancelled = client.wait(sent.requestId, undefined, controller.signal);
  const serverSocket = await waitFrame;
  const serverClosed = once(serverSocket, "close");
  controller.abort();
  await assert.rejects(cancelled, (error: Error) => error.name === "AbortError");
  await serverClosed;
  const retry = client.wait(sent.requestId, undefined, undefined);
  broker.replyFromMain(sent.requestId, "Still active");
  assert.equal(await retry, "Still active");
});

test("interrupts child waits for queued main requests without consuming the original request", async () => {
  const { broker, credentials, observeNextFrame } = await setup(() => undefined);
  const client = createBrokerClient(credentials);
  const childRequest = await client.send({ recipient: "main", message: "Need the first decision" }, undefined);
  const waitFrame = observeNextFrame();
  const interruptedWait = client.wait(childRequest.requestId, undefined, undefined);
  await waitFrame;
  const mainRequest = broker.createMainRequest("job_1", "Handle this request next");
  assert.equal(broker.markMainRequestQueued(mainRequest.requestId), true);
  assert.equal(broker.interruptChildWaits("job_1"), 1);
  await assert.rejects(interruptedWait, /interrupted.*original request remains active/is);
  await assert.rejects(
    client.wait(childRequest.requestId, undefined, undefined),
    /interrupted.*original request remains active/is,
  );

  assert.deepEqual(await client.send({ requestId: mainRequest.requestId, message: "Next response" }, undefined), {
    requestId: mainRequest.requestId,
    accepted: true,
    duplicate: false,
  });
  broker.replyFromMain(childRequest.requestId, "First decision");
  assert.equal(await client.wait(childRequest.requestId, undefined, undefined), "First decision");
  assert.equal(broker.interruptChildWaits("job_1"), 0);
});

test.each(transports)(
  "%s: enforces four combined outstanding requests and limits consumed replay",
  async (transport) => {
    const { broker, client } = await setupTransport(transport, () => undefined);
    const requestIds: string[] = [];
    for (let index = 0; index < 2; index++) {
      requestIds.push((await client.send({ recipient: "main", message: `Child ${index}` }, undefined)).requestId);
      requestIds.push(broker.createMainRequest("job_1", `Main ${index}`).requestId);
    }
    await assert.rejects(
      () => client.send({ recipient: "main", message: "Fifth" }, undefined),
      /at most 4 outstanding/i,
    );
    for (const requestId of requestIds.filter((_requestId, index) => index % 2 === 0)) {
      broker.replyFromMain(requestId, "Response");
      await client.wait(requestId, undefined, undefined);
    }
    for (const requestId of requestIds.filter((_requestId, index) => index % 2 === 1)) {
      await client.send({ requestId, message: "Response" }, undefined);
    }
    const newer: string[] = [];
    for (let index = 0; index < 5; index++) {
      const sent = await client.send({ recipient: "main", message: `New ${index}` }, undefined);
      newer.push(sent.requestId);
      broker.replyFromMain(sent.requestId, `New response ${index}`);
      await client.wait(sent.requestId, undefined, undefined);
    }
    await assert.rejects(() => client.wait(requestIds[0] ?? "missing", undefined, undefined), /unknown or expired/i);
    assert.equal(await client.wait(newer.at(-1) ?? "missing", undefined, undefined), "New response 4");
  },
);

test("rejects cross-job responses, concurrent waits, wrong recipients, and revoked tokens", async () => {
  const { broker, credentials, observeNextFrame } = await setup(() => undefined);
  const secondCredentials = broker.issueCredentials({ jobId: "job_2", generation: 1 });
  const first = createBrokerClient(credentials);
  const second = createBrokerClient(secondCredentials);
  const childRequest = await first.send({ recipient: "main", message: "Private to job one" }, undefined);
  await assert.rejects(() => second.wait(childRequest.requestId, 1, undefined), /unknown or expired/i);
  const mainRequest = broker.createMainRequest("job_1", "Private main request");
  await assert.rejects(
    () => second.send({ requestId: mainRequest.requestId, message: "cross-job" }, undefined),
    /unauthorized/i,
  );
  await first.send({ requestId: mainRequest.requestId, message: "authorized" }, undefined);
  await assert.rejects(
    () => first.send({ recipient: "job_2", message: "peer" } as unknown as Parameters<typeof first.send>[0], undefined),
    /only to recipient "main"/i,
  );
  const controller = new AbortController();
  const waitFrame = observeNextFrame();
  const active = first.wait(childRequest.requestId, undefined, controller.signal);
  const serverSocket = await waitFrame;
  await assert.rejects(() => first.wait(childRequest.requestId, 1, undefined), /wait is already active/i);
  const serverClosed = once(serverSocket, "close");
  controller.abort();
  await assert.rejects(active, (error: Error) => error.name === "AbortError");
  await serverClosed;
  broker.revokeJob("job_1");
  await assert.rejects(() => first.send({ recipient: "main", message: "stale" }, undefined), /unauthenticated/i);
});

test.each(transports)("%s: rolls back child requests and responses when main delivery fails", async (transport) => {
  let fail = true;
  const { broker, client } = await setupTransport(transport, () => {
    if (fail) throw new Error("delivery unavailable");
  });
  await assert.rejects(
    () => client.send({ recipient: "main", message: "Question" }, undefined),
    /delivery unavailable/i,
  );
  assert.equal(broker.hasPendingMainRequest(), false);
  fail = false;
  const mainRequest = broker.createMainRequest("job_1", "Question from main");
  fail = true;
  await assert.rejects(
    () => client.send({ requestId: mainRequest.requestId, message: "Response" }, undefined),
    /delivery unavailable/i,
  );
  fail = false;
  assert.deepEqual(await client.send({ requestId: mainRequest.requestId, message: "Retry" }, undefined), {
    requestId: mainRequest.requestId,
    accepted: true,
    duplicate: false,
  });
});

test("revocation and repeated shutdown settle pending waits once", async () => {
  const { broker, credentials, observeNextFrame } = await setup(() => undefined);
  const client = createBrokerClient(credentials);
  const sent = await client.send({ recipient: "main", message: "Pending" }, undefined);
  const waitFrame = observeNextFrame();
  const pending = client.wait(sent.requestId, undefined, undefined);
  await waitFrame;
  broker.revokeJob("job_1");
  await assert.rejects(pending, /no longer active/i);
  assert.throws(() => broker.replyFromMain(sent.requestId, "stale"), /unauthorized|expired/i);
  await broker.shutdown();
  await broker.shutdown();
});

test("supports short authenticated traffic while every supported job holds four waits", async () => {
  const { broker, credentials, observeNextFrame } = await setup(() => undefined);
  const jobs = await Promise.all(
    Array.from({ length: MAX_ACTIVE_JOB_LIMIT }, async (_, index) => {
      const jobId = `job_${index + 1}`;
      const client = createBrokerClient(index === 0 ? credentials : broker.issueCredentials({ jobId, generation: 1 }));
      // Replay this response later to exercise short traffic without adding an outstanding request.
      const mainRequest = broker.createMainRequest(jobId, "Prepare for a replay");
      const shortRequest = { requestId: mainRequest.requestId, message: `Short response from ${jobId}` };
      await client.send(shortRequest, undefined);
      const requests = [];
      for (let slot = 0; slot < MAX_OUTSTANDING_REQUESTS; slot++) {
        const label = `${jobId} request ${slot + 1}`;
        const { requestId } = await client.send({ recipient: "main", message: label }, undefined);
        requests.push({ requestId, slot, reply: `Reply to ${label}` });
      }
      return { client, shortRequest, requests };
    }),
  );
  const holds = jobs.flatMap(({ client, requests }) =>
    requests.map((request) => {
      const controller = new AbortController();
      const frame = observeNextFrame();
      const result = client.wait(request.requestId, undefined, controller.signal);
      return { ...request, controller, frame, result };
    }),
  );
  // Wait for real frames, but report early disconnects rather than timing out while waiting for them.
  const sockets = await Promise.race([
    Promise.all(holds.map(({ frame }) => frame)),
    ...holds.map(({ result }) => result.then(() => assert.fail("Wait resolved before a reply"))),
  ]);
  await Promise.all(
    jobs.map(async ({ client, shortRequest }) => {
      assert.deepEqual(await client.send(shortRequest, undefined), {
        requestId: shortRequest.requestId,
        accepted: false,
        duplicate: true,
      });
    }),
  );
  assert.ok(sockets.every((socket) => !socket.writableEnded && !socket.destroyed));
  const socketClosures = sockets.map((socket) => new Promise<void>((resolve) => socket.once("close", () => resolve())));

  const [cancelled, ...remaining] = holds;
  assert.ok(cancelled);
  cancelled.controller.abort();
  await assert.rejects(cancelled.result, { name: "AbortError" });
  await Promise.race(socketClosures);
  assert.equal(sockets.filter((socket) => socket.destroyed).length, 1);

  const shutdownWaits = remaining.filter(({ slot }) => slot === MAX_OUTSTANDING_REQUESTS - 1);
  const answered = remaining.filter(({ slot }) => slot < MAX_OUTSTANDING_REQUESTS - 1);
  await Promise.all(
    answered.map(async ({ requestId, reply, result }) => {
      assert.equal(broker.replyFromMain(requestId, reply).accepted, true);
      assert.equal(await result, reply);
    }),
  );
  assert.equal(sockets.filter((socket) => !socket.writableEnded && !socket.destroyed).length, shutdownWaits.length);

  await broker.shutdown();
  await Promise.all(
    shutdownWaits.map(({ result }) =>
      assert.rejects(result, /session shut down|closed without a response|ECONNRESET/i),
    ),
  );
  await Promise.all(socketClosures);
});

test("rejects incomplete, malformed, unauthenticated, and oversized frames", async () => {
  const timeoutBroker = new MessageBroker({
    onMessage: () => undefined,
    requestFrameTimeoutMs: 5,
  });
  brokers.push(timeoutBroker);
  await timeoutBroker.start();
  const timeoutCredentials = timeoutBroker.issueCredentials({ jobId: "job_1", generation: 1 });
  assert.match(String((await raw(timeoutCredentials, "{")).error), /frame timed out/i);

  const { credentials } = await setup(() => undefined);
  assert.match(String((await raw(credentials, "not-json\n")).error), /malformed/i);
  assert.match(
    String(
      (
        await raw(
          credentials,
          `${JSON.stringify({ type: "send", token: "0".repeat(64), recipient: "main", message: "x" })}\n`,
        )
      ).error,
    ),
    /unauthenticated/i,
  );
  assert.match(String((await raw(credentials, `${"x".repeat(MAX_FRAME_BYTES + 1)}\n`)).error), /size limit/i);
});

test.each(transports)("%s: bounds message bytes and lines for intact protocol envelopes", async (transport) => {
  const { broker, client } = await setupTransport(transport, () => undefined);
  await assert.rejects(
    () => client.send({ recipient: "main", message: "x".repeat(MAX_MESSAGE_BYTES + 1) }, undefined),
    /48 KiB|49152/i,
  );
  const tooManyLines = Array.from({ length: MAX_MESSAGE_LINES + 1 }, () => "x").join("\n");
  await assert.rejects(
    () => client.send({ recipient: "main", message: tooManyLines }, undefined),
    /at most 1992 lines/i,
  );
  const maximum = "\n".repeat(MAX_MESSAGE_LINES - 1) + "x".repeat(MAX_MESSAGE_BYTES - MAX_MESSAGE_LINES + 1);
  const sent = await client.send({ recipient: "main", message: maximum }, undefined);
  assert.throws(() => broker.replyFromMain(sent.requestId, tooManyLines), /at most 1992 lines/i);
  const mainRequest = broker.createMainRequest("job_1", "Question");
  await assert.rejects(
    () => client.send({ requestId: mainRequest.requestId, message: tooManyLines }, undefined),
    /at most 1992 lines/i,
  );
});

test("a mismatched IPC contract cannot declare the child ready", async () => {
  const broker = new MessageBroker({ onMessage: () => {} });
  brokers.push(broker);
  const server = await createMessagingServer(broker.registerIpcJob({ jobId: "one", generation: 1 }));
  cleanup.push(server.close);
  const [parent, child] = memoryLinkPair();
  server.accept(parent);
  const host = createHost({ onError: () => child.close() });
  cleanup.push(() => host.close(BACKGROUND_CONTEXT));
  host.connect(child, { principal: { kind: "main" } }, BACKGROUND_CONTEXT);
  await host.load([], BACKGROUND_CONTEXT);
  const wrong = remote("subagents.messaging", {
    version: 2,
    params: {},
    hostAddress: () => hostKind("subagents")(),
    methods: { ready: method() },
  });
  const startup = withAbortSignal(AbortSignal.timeout(100), BACKGROUND_CONTEXT);
  await assert.rejects(async () => {
    const ref = await host.get(wrong, {}, startup);
    await ref.ready(startup);
  });
  assert.equal(server.ready, false);
});

test("IPC requires receipt before freeing a slot and retains the original response for retries", async () => {
  const broker = new MessageBroker({ onMessage: () => {} });
  brokers.push(broker);
  const job = broker.registerIpcJob({ jobId: "one", generation: 1 });
  const { client } = await ipcClient(job);
  const { requestId } = await client.send({ recipient: "main", message: "A" }, undefined);
  for (let i = 1; i < MAX_OUTSTANDING_REQUESTS; i++) broker.createMainRequest("one", "B");
  broker.replyFromMain(requestId, "Original");
  assert.equal(await job.wait(requestId), "Original");
  assert.throws(() => broker.createMainRequest("one", "Full"), /outstanding/);
  assert.equal(await client.wait(requestId, undefined, undefined), "Original");
  broker.createMainRequest("one", "Free");
  job.received(requestId);
  assert.equal(await client.wait(requestId, undefined, undefined), "Original");
});

test("cancelling a wait stops a stalled receipt acknowledgement and preserves replay", async () => {
  const broker = new MessageBroker({ onMessage: () => {} });
  brokers.push(broker);
  const job = broker.registerIpcJob({ jobId: "one", generation: 1 });
  const { client, parent } = await ipcClient(job);
  const { requestId } = await client.send({ recipient: "main", message: "Question" });
  broker.replyFromMain(requestId, "Original");

  const held = Promise.withResolvers<() => void>();
  const receive = job.received;
  const send = parent.send.bind(parent);
  vi.spyOn(job, "received").mockImplementationOnce((id) => {
    receive(id);
    vi.spyOn(parent, "send").mockImplementationOnce((frame) => held.resolve(() => send(frame)));
  });
  const controller = new AbortController();
  const pending = client.wait(requestId, undefined, controller.signal);
  const release = await held.promise;
  controller.abort(new Error("private reason"));
  try {
    await assert.rejects(pending, { name: "AbortError", message: "Subagent broker request was cancelled." });
  } finally {
    release();
  }
  assert.equal(await client.wait(requestId, undefined), "Original");
});

test("IPC limits a pending wait to its own call, link and session generation", async () => {
  const broker = new MessageBroker({ onMessage: () => {} });
  brokers.push(broker);
  const job = broker.registerIpcJob({ jobId: "one", generation: 1 });
  const { client, child } = await ipcClient(job);
  const other = await ipcClient(broker.registerIpcJob({ jobId: "two", generation: 1 }));
  const { requestId } = await client.send({ recipient: "main", message: "A" }, undefined);
  const question = broker.createMainRequest("one", "B");
  await assert.rejects(other.client.wait(requestId, 1, undefined), /unknown or expired/i);
  await assert.rejects(other.client.send({ requestId: question.requestId, message: "C" }, undefined), /unauthorized/i);
  await assert.rejects(client.wait(requestId, 1, undefined), /wait timed out/i);
  const controller = new AbortController();
  const wait = client.wait(requestId, undefined, controller.signal);
  await assert.rejects(client.wait(requestId, 1, undefined), /already active/i);
  controller.abort(new Error("private reason"));
  await assert.rejects(wait, { name: "AbortError", message: "Subagent broker request was cancelled." });
  const retry = client.wait(requestId, undefined, undefined);
  await assert.rejects(client.wait(requestId, 1, undefined), /already active/i);
  broker.markMainRequestQueued(question.requestId);
  assert.equal(broker.interruptChildWaits("one"), 1);
  await assert.rejects(retry, /original request remains active/i);
  await client.send({ requestId: question.requestId, message: "C" }, undefined);
  broker.replyFromMain(requestId, "Original");
  assert.equal(await client.wait(requestId, undefined, undefined), "Original");
  job.revoke();
  const fresh = broker.registerIpcJob({ jobId: "one", generation: 2 });
  await assert.rejects(client.send({ recipient: "main", message: "stale" }, undefined), /inactive/i);
  child.close();
  job.revoke();
  const active = await ipcClient(fresh);
  const pending = await active.client.send({ recipient: "main", message: "D" }, undefined);
  const lost = active.client.wait(pending.requestId, undefined, undefined);
  await assert.rejects(active.client.wait(pending.requestId, 1, undefined), /already active/i);
  active.child.close();
  await assert.rejects(lost);
  assert.equal((await other.client.send({ recipient: "main", message: "still active" }, undefined)).accepted, true);
});

test("IPC leaves room for short calls with four waits on each of 32 jobs", async () => {
  const broker = new MessageBroker({ onMessage: () => {} });
  brokers.push(broker);
  const jobs = await Promise.all(
    Array.from({ length: MAX_ACTIVE_JOB_LIMIT }, async (_, i) => {
      const jobId = String(i);
      const { client } = await ipcClient(broker.registerIpcJob({ jobId, generation: 1 }));
      const { requestId } = broker.createMainRequest(jobId, "initial");
      const response = { requestId, message: "replay" };
      await client.send(response, undefined);
      const requests = await Promise.all(
        Array.from({ length: MAX_OUTSTANDING_REQUESTS }, () =>
          client.send({ recipient: "main", message: "pending" }, undefined),
        ),
      );
      const waits = requests.map(({ requestId }) => ({
        requestId,
        result: client.wait(requestId, undefined, undefined),
      }));
      assert.equal((await client.send(response, undefined)).duplicate, true);
      return waits;
    }),
  );
  await Promise.all(
    jobs.flat().map(async ({ requestId, result }) => {
      broker.replyFromMain(requestId, requestId);
      assert.equal(await result, requestId);
    }),
  );
});

async function setup(onMessage: (message: BrokerInboundMessage) => void) {
  const frameObservers: Array<(socket: Socket) => void> = [];
  const broker = new MessageBroker({
    onMessage,
    createServer: (listener) =>
      net.createServer((socket) => {
        const observer = frameObservers.shift();
        if (observer) observeRequestFrame(socket, observer);
        listener(socket);
      }),
  });
  brokers.push(broker);
  await broker.start();
  const credentials = broker.issueCredentials({ jobId: "job_1", generation: 1 });
  return {
    broker,
    credentials,
    observeNextFrame: () =>
      new Promise<Socket>((resolve) => {
        frameObservers.push(resolve);
      }),
  };
}

function observeRequestFrame(socket: Socket, observer: (socket: Socket) => void): void {
  let frame = Buffer.alloc(0);
  const onData = (chunk: Buffer) => {
    frame = Buffer.concat([frame, chunk]);
    if (!frame.includes(0x0a)) return;
    socket.off("data", onData);
    observer(socket);
  };
  socket.on("data", onData);
}

function raw(credentials: BrokerCredentials, content: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: credentials.host, port: credentials.port });
    let response = Buffer.alloc(0);
    socket.once("connect", () => socket.write(content));
    socket.on("data", (chunk: Buffer) => {
      response = Buffer.concat([response, chunk]);
    });
    socket.once("error", reject);
    socket.once("close", () => {
      try {
        resolve(JSON.parse(response.toString("utf8")) as Record<string, unknown>);
      } catch (error) {
        reject(error);
      }
    });
  });
}
