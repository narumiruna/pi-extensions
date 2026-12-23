import {
  bool,
  createHost,
  defineFacet,
  hostKind,
  type IpcPort,
  ipcLink,
  type Link,
  lit,
  method,
  num,
  obj,
  opt,
  remote,
  str,
  union,
} from "@earendil-works/chord";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { throwIfAborted } from "./cancellation.js";
import type { ChildCommunicationClient } from "./child-communication-tools.js";
import {
  BROKER_CALL_TIMEOUT_MS,
  type IpcJob,
  MAX_IDENTIFIER_LENGTH,
  MAX_MESSAGE_BYTES,
  MAX_OUTSTANDING_REQUESTS,
} from "./message-broker.js";
import { MAX_TIMEOUT_MS } from "./timeout.js";

const Main = hostKind("subagents");
const requestId = str({ max: MAX_IDENTIFIER_LENGTH });
const message = str({ max: MAX_MESSAGE_BYTES });
const Messaging = remote("subagents.messaging", {
  version: 1,
  params: {},
  hostAddress: () => Main(),
  methods: {
    ready: method(),
    send: method(
      union([obj({ recipient: lit("main"), message }), obj({ requestId, message })]),
      obj({ requestId, accepted: bool(), duplicate: bool() }),
    ),
    wait: method(obj({ requestId, timeoutMs: opt(num({ min: 0, max: MAX_TIMEOUT_MS })) }), message),
    received: method(obj({ requestId })),
  },
});

type Principal = { kind: "main" } | { kind: "child"; jobId: string; generation: number };
const main = { kind: "main" } as const;

export async function createMessagingServer(job: IpcJob) {
  let ready = false;
  let link: Link | undefined;
  const host = createHost<Principal>({
    address: Main(),
    principal: main,
    callWindow: MAX_OUTSTANDING_REQUESTS + 1,
    onError: () => link?.close(),
  });
  const facet = defineFacet<Principal>((provider) => {
    provider.serve(Messaging, (_, principal) => {
      if (principal.kind !== "child" || principal.jobId !== job.jobId || principal.generation !== job.generation) {
        throw new Error("Inactive subagent messaging principal.");
      }
      return {
        ready: async () => {
          ready = true;
          return null;
        },
        send: async (args) => job.send(args),
        wait: ({ requestId, timeoutMs }, ctx) => job.wait(requestId, timeoutMs, ctx.abortSignal),
        received: async ({ requestId }) => {
          job.received(requestId);
          return null;
        },
      };
    });
  });
  const close = async () => {
    job.revoke();
    await host.close(BACKGROUND_CONTEXT);
  };
  try {
    const report = await host.load([{ name: "@narumitw/pi-subagents", facet }], BACKGROUND_CONTEXT);
    if (report.failed.length) throw new Error("Subagent IPC registration failed.");
    return {
      accept(connection: Link | IpcPort) {
        link = "onMessage" in connection ? connection : ipcLink(connection);
        host.accept(
          link,
          { principal: { kind: "child", jobId: job.jobId, generation: job.generation } },
          BACKGROUND_CONTEXT,
        );
      },
      get ready() {
        return ready;
      },
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

export function childLink() {
  if (!process.connected || !process.send) throw new Error("Missing subagent IPC channel.");
  return ipcLink(process as IpcPort);
}

export async function connectMessaging(
  link: Link,
  signal?: AbortSignal,
): Promise<ChildCommunicationClient & { close(): Promise<void> }> {
  const host = createHost({ onError: () => link.close() });
  try {
    host.connect(link, { principal: main }, BACKGROUND_CONTEXT);
    const startup = callContext(signal, BROKER_CALL_TIMEOUT_MS);
    await host.load([], startup);
    const ref = await host.get(Messaging, {}, startup);
    await ref.ready(startup);
    return {
      async send(params, signal) {
        try {
          return await ref.send(params, callContext(signal, BROKER_CALL_TIMEOUT_MS));
        } catch (error) {
          throwIfAborted(signal, "Subagent broker request was cancelled.");
          throw error;
        }
      },
      async wait(requestId, timeoutMs, signal) {
        const cancelled = "Subagent broker request was cancelled.";
        try {
          const answer = await ref.wait(
            { requestId, ...(timeoutMs === undefined ? {} : { timeoutMs }) },
            callContext(signal),
          );
          throwIfAborted(signal, cancelled);
          await ref.received({ requestId }, callContext(signal, BROKER_CALL_TIMEOUT_MS));
          throwIfAborted(signal, cancelled);
          return answer;
        } catch (error) {
          throwIfAborted(signal, cancelled);
          throw error;
        }
      },
      async close() {
        ref.release();
        await host.close(BACKGROUND_CONTEXT);
      },
    };
  } catch (error) {
    await host.close(BACKGROUND_CONTEXT);
    throw error;
  }
}

function callContext(signal?: AbortSignal, timeout?: number) {
  if (timeout !== undefined) {
    const deadline = AbortSignal.timeout(timeout);
    signal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  }
  return signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
}
