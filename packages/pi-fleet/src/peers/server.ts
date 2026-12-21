import { chmod, lstat } from "node:fs/promises";
import { createServer, type Server, type Socket } from "node:net";
import { basename } from "node:path";
import type { FleetTransportOptions } from "./connection-types.js";
import { MessageDelivery } from "./delivery-policy.js";
import {
  DEFAULT_REQUEST_TIMEOUT_MS,
  FRAME_REPLAY_CAPACITY,
  FRAME_REPLAY_TTL_MS,
  MAX_DISCOVERY_MANIFESTS,
  MAX_PENDING_CONNECTIONS,
  MAX_REQUESTS_PER_MINUTE,
  MAX_TOTAL_REQUESTS_PER_MINUTE,
  RATE_WINDOW_MS,
} from "./limits.js";
import {
  createSignedEndpointManifest,
  createSignedFrame,
  FixedWindowRateLimiter,
  type FleetPeerDescription,
  JsonLineDecoder,
  ReplayWindow,
  type SignedFleetFrame,
  verifySignedFrame,
} from "./protocol/index.js";
import {
  cleanupStaleRuntimeEntries,
  createEndpointPaths,
  type EndpointPaths,
  ensureGroupRuntimeDirectory,
  publishManifest,
  removeOwnedEndpoint,
} from "./runtime-directory.js";
import { closeSocketServer, listenSocketServer, randomId, throwIfAborted, writeFrame } from "./transport-io.js";

export class TransportServer {
  private server?: Server;
  private paths?: EndpointPaths;
  private ownsEndpointFiles = false;
  private readonly sockets = new Set<Socket>();
  private readonly pendingTasks = new Set<Promise<void>>();
  private readonly frameReplay = new ReplayWindow(FRAME_REPLAY_CAPACITY, FRAME_REPLAY_TTL_MS);
  private readonly senderRateLimiter = new FixedWindowRateLimiter(
    MAX_REQUESTS_PER_MINUTE,
    RATE_WINDOW_MS,
    MAX_DISCOVERY_MANIFESTS,
  );
  private readonly totalRateLimiter = new FixedWindowRateLimiter(MAX_TOTAL_REQUESTS_PER_MINUTE, RATE_WINDOW_MS, 1);
  private readonly delivery: MessageDelivery;

  constructor(
    private readonly options: FleetTransportOptions,
    private readonly peer: FleetPeerDescription,
    private readonly now: () => number,
    private readonly lifecycle: AbortSignal,
  ) {
    this.delivery = new MessageDelivery(options, peer, now, lifecycle);
  }

  get directory(): string | undefined {
    return this.paths?.directory;
  }

  get peerDescription(): FleetPeerDescription {
    return { ...this.peer, idle: this.options.isIdle?.() ?? true };
  }

  get endpointManifest(): (EndpointPaths & { peer: FleetPeerDescription }) | undefined {
    return this.paths ? { ...this.paths, peer: this.peerDescription } : undefined;
  }

  async listen(signal?: AbortSignal): Promise<void> {
    const directory = await ensureGroupRuntimeDirectory(this.options.group.id, {
      ...(this.options.baseDirectory ? { baseDirectory: this.options.baseDirectory } : {}),
    });
    await cleanupStaleRuntimeEntries(directory, this.now());
    throwIfAborted(signal, "Pi Fleet transport start aborted");
    const paths = createEndpointPaths(directory, this.peer.endpointId);
    await assertEndpointPathsAvailable(paths);
    const server = createServer((socket) => this.acceptSocket(socket));
    this.server = server;
    this.paths = paths;
    await listenSocketServer(server, paths.socketPath, signal);
    server.unref();
    this.ownsEndpointFiles = true;
    await chmod(paths.socketPath, 0o600);
    throwIfAborted(signal, "Pi Fleet transport start aborted");
    await publishManifest(
      paths.manifestPath,
      createSignedEndpointManifest(
        {
          groupId: this.options.group.id,
          endpointId: this.peer.endpointId,
          sessionId: this.peer.sessionId,
          socketName: basename(paths.socketPath),
          pid: this.peer.pid,
          publishedAt: this.now(),
        },
        this.options.group.secret,
      ),
    );
    throwIfAborted(signal, "Pi Fleet transport start aborted");
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = undefined;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
    if (server) await closeSocketServer(server);
    await Promise.allSettled([...this.pendingTasks]);
    this.pendingTasks.clear();
    this.delivery.clearPending();
    const paths = this.paths;
    if (paths && this.ownsEndpointFiles) await removeOwnedEndpoint(paths);
    this.ownsEndpointFiles = false;
    this.paths = undefined;
  }

  private acceptSocket(socket: Socket): void {
    if (
      this.lifecycle.aborted ||
      this.sockets.size >= MAX_PENDING_CONNECTIONS ||
      this.pendingTasks.size >= MAX_PENDING_CONNECTIONS
    ) {
      socket.destroy();
      return;
    }
    this.sockets.add(socket);
    const connection = new AbortController();
    const timer = setTimeout(() => {
      connection.abort();
      socket.destroy();
    }, this.options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS);
    timer.unref();
    let handled = false;
    const decoder = new JsonLineDecoder({
      onValue: (value) => {
        if (handled) {
          socket.destroy();
          return;
        }
        handled = true;
        const task = this.handleIncoming(socket, value, connection.signal);
        this.pendingTasks.add(task);
        void task.then(
          () => this.pendingTasks.delete(task),
          () => this.pendingTasks.delete(task),
        );
      },
      onError: () => socket.destroy(),
    });
    socket.on("data", (chunk) => decoder.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk));
    socket.on("end", () => decoder.finish());
    socket.on("error", () => undefined);
    socket.on("close", () => {
      clearTimeout(timer);
      connection.abort();
      this.sockets.delete(socket);
    });
  }

  private async handleIncoming(socket: Socket, value: unknown, signal: AbortSignal): Promise<void> {
    try {
      const now = this.now();
      const frame = verifySignedFrame(value, this.options.group.secret, {
        expectedGroupId: this.options.group.id,
        expectedTargetSessionId: this.peer.sessionId,
        expectedTargetEndpointId: this.peer.endpointId,
        now,
        replay: this.frameReplay,
        shutdownKey: this.options.parent?.shutdownKey,
      });
      if (frame.payload.kind === "shutdown") {
        const parent = this.options.parent;
        if (!parent || frame.senderSessionId !== parent.sessionId || frame.payload.launchId !== this.peer.launchId) {
          throw new Error("Pi Fleet shutdown does not match this launch");
        }
        const accepted = parent.onShutdown();
        await this.respond(
          socket,
          frame,
          accepted ? { kind: "ack", status: "accepted" } : { kind: "ack", status: "busy", code: "target_busy" },
          parent.shutdownKey,
        );
        return;
      }
      const totalAccepted = this.totalRateLimiter.accept("all", now);
      const senderAccepted = this.senderRateLimiter.accept(frame.senderSessionId, now);
      if (!totalAccepted || !senderAccepted) {
        const retryAfterMs = Math.max(
          totalAccepted ? 0 : this.totalRateLimiter.retryAfterMs("all", now),
          senderAccepted ? 0 : this.senderRateLimiter.retryAfterMs(frame.senderSessionId, now),
        );
        await this.respond(socket, frame, {
          kind: "ack",
          status: "busy",
          code: "rate_limited",
          error: "Target session rate limit exceeded",
          retryAfterMs,
        });
        return;
      }
      if (frame.payload.kind === "describe") {
        await this.respond(socket, frame, { kind: "description", peer: this.peerDescription });
        return;
      }
      await this.delivery.deliver(frame, now, signal, (ack) => this.respond(socket, frame, ack));
    } catch {
      socket.destroy();
    }
  }

  private async respond(
    socket: Socket,
    request: SignedFleetFrame,
    payload: SignedFleetFrame["payload"],
    secret = this.options.group.secret,
  ): Promise<void> {
    const response = createSignedFrame(
      {
        groupId: this.options.group.id,
        requestId: request.requestId,
        targetSessionId: request.senderSessionId,
        targetEndpointId: request.senderEndpointId,
        senderSessionId: this.peer.sessionId,
        senderEndpointId: this.peer.endpointId,
        issuedAt: this.now(),
        nonce: randomId("nonce"),
        payload,
      },
      secret,
    );
    await writeFrame(socket, response);
    socket.end();
  }
}

async function assertEndpointPathsAvailable(paths: EndpointPaths): Promise<void> {
  for (const path of [paths.manifestPath, paths.socketPath]) {
    try {
      await lstat(path);
      throw new Error("Pi Fleet endpoint identity is already in use");
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
        continue;
      }
      throw error;
    }
  }
}
