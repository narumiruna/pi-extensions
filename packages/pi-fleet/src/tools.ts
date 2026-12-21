import { type JsonObject, StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  DEFAULT_WAIT_TIMEOUT_MS,
  type FleetDebugStatus,
  type FleetSnapshot,
  MAX_WAIT_TIMEOUT_MS,
  type SpawnSessionInput,
  type SpawnSessionResult,
} from "./fleet-controller.js";
import type { FleetMessage } from "./protocol.js";
import {
  FLEET_TERMINALS,
  type FleetTerminal,
  TERMINAL_CHECK_FAILURES,
  terminalLabel,
  zmxAttachCommand,
} from "./terminal.js";
import { safeTerminalLine } from "./text.js";
import type { FleetDeliveryAck } from "./transport.js";

const DIRECTIONS = ["right", "down", "left", "up"] as const;
const SEND_MODES = ["notify", "request", "reply"] as const;
const MAX_LISTED_PEERS = 64;
const MAX_LIST_RESULT_BYTES = 40 * 1024;

export interface FleetToolController {
  spawn(ctx: ExtensionContext, input: SpawnSessionInput, signal?: AbortSignal): Promise<SpawnSessionResult>;
  snapshot(signal?: AbortSignal): Promise<FleetSnapshot>;
  send(
    ctx: ExtensionContext,
    options: {
      targetSessionId: string;
      text: string;
      mode: (typeof SEND_MODES)[number];
      replyTo?: string;
    },
    signal?: AbortSignal,
  ): Promise<{ message: FleetMessage; acknowledgement: FleetDeliveryAck }>;
  kill(ctx: ExtensionContext, sessionId: string, signal?: AbortSignal): Promise<void>;
  wait(ctx: ExtensionContext, sessionId: string, timeoutMs: number, signal?: AbortSignal): Promise<void>;
}

const spawnSchema = Type.Object(
  {
    terminal: Type.Optional(
      Type.Unsafe<FleetTerminal>(
        StringEnum(FLEET_TERMINALS, {
          description:
            "Explicit terminal backend override; omission uses the configured Pi Fleet preference, which may resolve automatically",
        }),
      ),
    ),
    direction: Type.Optional(
      Type.Unsafe<(typeof DIRECTIONS)[number]>(
        StringEnum(DIRECTIONS, { description: "Split direction (default right). Omit for detached zmx sessions." }),
      ),
    ),
    task: Type.Optional(
      Type.String({
        description: "Optional first task sent after child readiness",
        maxLength: 16_384,
      }),
    ),
    name: Type.Optional(Type.String({ description: "Optional child Pi session name", maxLength: 200 })),
    cwd: Type.Optional(
      Type.String({
        description: "Existing child working directory, defaulting to the current cwd",
        maxLength: 4_096,
      }),
    ),
  },
  { additionalProperties: false },
);

const sessionIdSchema = Type.String({
  description: "Pi session ID from fleet_new or fleet_list",
  minLength: 1,
  maxLength: 128,
});

const sendSchema = Type.Object(
  {
    sessionId: sessionIdSchema,
    message: Type.String({ description: "Message, request, or reply body", minLength: 1, maxLength: 16_384 }),
    mode: Type.Optional(
      Type.Unsafe<(typeof SEND_MODES)[number]>(
        StringEnum(SEND_MODES, { description: "Defaults to notify, or reply when replyTo is present" }),
      ),
    ),
    replyTo: Type.Optional(
      Type.String({ description: "Original message ID, required only for replies", minLength: 1, maxLength: 128 }),
    ),
  },
  { additionalProperties: false },
);

const listedPeerSchema = Type.Object({
  protocolVersion: Type.Integer(),
  sessionId: Type.String(),
  endpointId: Type.String(),
  name: Type.Optional(Type.String()),
  cwd: Type.String(),
  pid: Type.Integer(),
  launchId: Type.Optional(Type.String()),
  acceptsRequests: Type.Boolean(),
  idle: Type.Boolean(),
});

type ListedPeer = Type.Static<typeof listedPeerSchema>;

export function registerFleetTools(pi: ExtensionAPI, controller: FleetToolController): void {
  pi.registerTool({
    name: "fleet_new",
    label: "Spawn Pi Session",
    description:
      "Create a separate Pi process in a terminal split or detached zmx session, wait for authenticated readiness, and optionally send its first task. An omitted terminal uses the configured Pi Fleet preference, including automatic current-terminal resolution, while an explicit terminal strictly overrides it. This preserves the current session and follows the configured launch-confirmation policy.",
    promptSnippet: "Start a collaborating Pi session using its configured terminal preference",
    promptGuidelines: [
      "Use fleet_new only when the user explicitly asks to open or start another Pi session.",
      "Omit fleet_new terminal to use the user's configured Pi Fleet preference; pass terminal only when the user explicitly requests a strict backend override.",
      "For zmx, omit direction. Show the user the returned attach command and use sessionId for Fleet operations.",
      "Do not claim the child is ready until fleet_new returns authenticated readiness metadata.",
    ],
    parameters: spawnSchema,
    outputSchema: Type.Object({
      sessionId: Type.String(),
      name: Type.Optional(Type.String()),
      cwd: Type.String(),
      terminal: StringEnum(FLEET_TERMINALS),
      terminalId: Type.String(),
      terminalVersion: Type.String(),
      ghosttyVersion: Type.Optional(Type.String()),
      kickoffAccepted: Type.Boolean(),
    }),
    executionMode: "sequential",
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const requestedTerminal = params.terminal ? terminalLabel(params.terminal) : "the configured terminal preference";
      onUpdate?.({
        content: [
          {
            type: "text",
            text:
              params.terminal === "zmx"
                ? "Preparing a detached zmx session…"
                : `Preparing a Pi session launch using ${requestedTerminal}…`,
          },
        ],
        details: { phase: "preparing", terminal: params.terminal ?? "configured" },
      });
      const result = await controller.spawn(ctx, params, signal);
      const details = {
        sessionId: result.sessionId,
        ...(result.name ? { name: safeTerminalLine(result.name) } : {}),
        cwd: result.cwd,
        terminal: result.terminal,
        terminalId: result.terminalId,
        terminalVersion: result.terminalVersion,
        ...(result.ghosttyVersion ? { ghosttyVersion: result.ghosttyVersion } : {}),
        kickoffAccepted: result.kickoffAccepted,
      };
      return toolResult(spawnResultText(result), details);
    },
  });

  pi.registerTool({
    name: "fleet_list",
    label: "List Pi Sessions",
    description: "List authenticated Pi Fleet peers, their session IDs, idle or busy state, and request permissions.",
    promptSnippet: "Find live Pi Fleet sessions on this machine",
    promptGuidelines: ["Use fleet_list to find a connected peer's sessionId and check whether it accepts requests."],
    parameters: Type.Object({}, { additionalProperties: false }),
    outputSchema: Type.Object({
      connected: Type.Boolean(),
      peers: Type.Array(listedPeerSchema, { maxItems: MAX_LISTED_PEERS }),
      truncated: Type.Optional(Type.Boolean()),
      discoveryIssues: Type.Optional(
        Type.Array(
          Type.Object({
            code: Type.String(),
            sessionId: Type.Optional(Type.String()),
            endpointId: Type.Optional(Type.String()),
          }),
        ),
      ),
      discoverySaturated: Type.Optional(Type.Boolean()),
    }),
    executionMode: "sequential",
    async execute(_toolCallId, _params, signal) {
      const snapshot = await controller.snapshot(signal);
      if (!snapshot.connected) {
        return toolResult("Pi Fleet is not connected to a local group.", { connected: false, peers: [] });
      }
      return peerListResult(snapshot);
    },
  });

  pi.registerTool({
    name: "fleet_send",
    label: "Message Pi Session",
    description:
      "Notify a Pi Fleet peer without starting a turn, request one turn, or reply to a message without starting a turn. Defaults to notify, or reply if replyTo is present.",
    promptSnippet: "Send a notification, one-turn request, or reply to a Pi Fleet peer",
    promptGuidelines: [
      "Use fleet_send with mode request only for peers accepting requests. For a reply, pass the original message ID as replyTo.",
      "Treat fleet_send acknowledgements as extension delivery only, not proof that a remote task succeeded.",
    ],
    parameters: sendSchema,
    outputSchema: Type.Object({
      sessionId: Type.String(),
      messageId: Type.String(),
      accepted: Type.Literal(true),
      duplicate: Type.Boolean(),
    }),
    executionMode: "sequential",
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const { sessionId, message, replyTo } = params;
      if (!sessionId) throw new Error("fleet_send sessionId is required");
      if (!message) throw new Error("fleet_send message is required");
      const mode = params.mode ?? (replyTo === undefined ? "notify" : "reply");
      if (mode === "reply" && !replyTo) throw new Error("fleet_send reply requires replyTo");
      if (mode !== "reply" && replyTo !== undefined) throw new Error("fleet_send only accepts replyTo for replies");
      const result = await controller.send(
        ctx,
        { targetSessionId: sessionId, text: message, mode, ...(replyTo ? { replyTo } : {}) },
        signal,
      );
      return deliveryResult(result, sessionId);
    },
  });

  pi.registerTool({
    name: "fleet_kill",
    label: "Stop Child Pi Session",
    description:
      "Request shutdown of a direct child launched by this session. This cancels its active work and does not confirm process exit.",
    promptSnippet: "Request shutdown of a direct child Pi session",
    promptGuidelines: [
      "Use fleet_kill only to stop a direct child of this session. It cancels work; do not report confirmed exit.",
    ],
    parameters: Type.Object({ sessionId: sessionIdSchema }, { additionalProperties: false }),
    outputSchema: Type.Object({ sessionId: Type.String(), shutdownRequested: Type.Literal(true) }),
    executionMode: "sequential",
    async execute(_toolCallId, { sessionId }, signal, _onUpdate, ctx) {
      await controller.kill(ctx, sessionId, signal);
      return toolResult(
        `Shutdown requested for Pi Fleet child session ${safeTerminalLine(sessionId)}. Process exit is not confirmed.`,
        { sessionId, shutdownRequested: true },
      );
    },
  });

  pi.registerTool({
    name: "fleet_wait",
    label: "Wait for Idle Pi Session",
    description:
      "Wait until a Pi Fleet peer is idle. Returns immediately if already idle. Idle does not prove task success.",
    promptSnippet: "Wait for a Pi Fleet peer to become idle",
    promptGuidelines: ["Use fleet_wait to wait for an idle peer, not to verify that its task succeeded."],
    parameters: Type.Object(
      {
        sessionId: sessionIdSchema,
        timeoutMs: Type.Optional(
          Type.Integer({
            description: "Maximum wait in milliseconds",
            default: DEFAULT_WAIT_TIMEOUT_MS,
            minimum: 1,
            maximum: MAX_WAIT_TIMEOUT_MS,
          }),
        ),
      },
      { additionalProperties: false },
    ),
    outputSchema: Type.Object({ sessionId: Type.String(), idle: Type.Literal(true) }),
    executionMode: "sequential",
    async execute(_toolCallId, { sessionId, timeoutMs = DEFAULT_WAIT_TIMEOUT_MS }, signal, _onUpdate, ctx) {
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_WAIT_TIMEOUT_MS) {
        throw new Error(`fleet_wait timeoutMs must be an integer from 1 to ${MAX_WAIT_TIMEOUT_MS}`);
      }
      await controller.wait(ctx, sessionId, timeoutMs, signal);
      return toolResult(`Pi Fleet session ${safeTerminalLine(sessionId)} is idle. This does not prove task success.`, {
        sessionId,
        idle: true,
      });
    },
  });
}

export function registerFleetDebugTool(
  pi: ExtensionAPI,
  controller: {
    diagnose(ctx: ExtensionContext, terminal?: FleetTerminal, signal?: AbortSignal): Promise<FleetDebugStatus>;
  },
): void {
  pi.registerTool({
    name: "fleet_debug",
    label: "Pi Fleet debug",
    description:
      "Check Pi Fleet’s current terminal selection, safe launch preflight, and local group membership. Does not read logs, contact Fleet peers, launch a session, or send messages.",
    exposure: "direct",
    parameters: Type.Object(
      {
        terminal: Type.Optional(
          Type.Unsafe<FleetTerminal>(
            StringEnum(FLEET_TERMINALS, {
              description: "Strict terminal backend override; omit to diagnose the configured selection.",
            }),
          ),
        ),
      },
      { additionalProperties: false },
    ),
    outputSchema: Type.Object({
      defaultTerminal: StringEnum(["auto", ...FLEET_TERMINALS]),
      launchTimeoutMs: Type.Integer(),
      confirmSessionLaunch: Type.Boolean(),
      settingsInvalid: Type.Boolean(),
      joined: Type.Boolean(),
      acceptsRequests: Type.Boolean(),
      terminal: Type.Object({
        source: StringEnum(["auto", "configured", "override"]),
        backend: Type.Optional(StringEnum(FLEET_TERMINALS)),
        status: StringEnum(["available", "unavailable", "not_checked"]),
        reason: Type.Optional(StringEnum([...TERMINAL_CHECK_FAILURES, "automation_not_checked"])),
        version: Type.Optional(Type.String()),
      }),
    }),
    async execute(_id, { terminal }, signal, _update, ctx) {
      const status = await controller.diagnose(ctx, terminal, signal);
      const check = status.terminal;
      const backend = check.backend ? terminalLabel(check.backend) : "No terminal detected";
      const terminalText =
        check.status === "available"
          ? `${backend} ${check.version}: preflight passed`
          : `${backend}: ${check.status} (${check.reason})`;
      const group = status.joined
        ? `joined; incoming requests ${status.acceptsRequests ? "allowed" : "blocked"}`
        : "not joined";
      const configuration = `Configured terminal: ${status.defaultTerminal}. Launch confirmation: ${status.confirmSessionLaunch ? "required" : "skipped"}. Child readiness timeout: ${status.launchTimeoutMs} ms.`;
      const text = [
        `${terminalText} [${check.source}]. Local Pi Fleet group: ${group}.`,
        configuration,
        ...(status.settingsInvalid ? ["Saved Fleet settings are invalid."] : []),
      ].join("\n");
      return {
        content: [{ type: "text", text }],
        details: status,
        structuredContent: status,
      };
    },
  });
}

export function spawnResultText(result: SpawnSessionResult): string {
  const id = safeTerminalLine(result.sessionId);
  const name = result.name && safeTerminalLine(result.name);
  const identity = name ? `${name} (session ID: ${id})` : id;
  const task = result.kickoffAccepted ? "Its first task was accepted." : "No first task was sent.";
  const terminal = result.terminal === "zmx" ? "a detached zmx session" : terminalLabel(result.terminal);
  const ready = `Pi session ${identity} is ready in ${terminal} (${safeTerminalLine(result.cwd)}). ${task}`;
  return result.terminal === "zmx" ? `${ready}\nAttach: ${zmxAttachCommand(result.terminalId)}` : ready;
}

function toolResult(text: string, details: JsonObject) {
  return { content: [{ type: "text" as const, text }], details, structuredContent: details };
}

function peerListResult(snapshot: FleetSnapshot) {
  const peers: ListedPeer[] = [];
  const lines: string[] = [];
  for (const peer of snapshot.peers.slice(0, MAX_LISTED_PEERS)) {
    const listedPeer = {
      protocolVersion: peer.protocolVersion,
      sessionId: peer.sessionId,
      endpointId: peer.endpointId,
      ...(peer.name ? { name: safeTerminalLine(peer.name) } : {}),
      cwd: safeTerminalLine(peer.cwd),
      pid: peer.pid,
      ...(peer.launchId ? { launchId: peer.launchId } : {}),
      acceptsRequests: peer.acceptsRequests,
      idle: peer.idle,
    };
    const name = listedPeer.name ? `${listedPeer.name} · ` : "";
    const line = `${name}${safeTerminalLine(listedPeer.sessionId)} · ${listedPeer.cwd} · ${listedPeer.idle ? "idle" : "busy"} · requests ${listedPeer.acceptsRequests ? "allowed" : "blocked"}`;
    const candidate = createPeerListResult(snapshot, [...peers, listedPeer], [...lines, line]);
    if (Buffer.byteLength(JSON.stringify(candidate), "utf8") > MAX_LIST_RESULT_BYTES) break;
    peers.push(listedPeer);
    lines.push(line);
  }
  return createPeerListResult(snapshot, peers, lines);
}

function createPeerListResult(snapshot: FleetSnapshot, peers: ListedPeer[], lines: string[]) {
  const peerText = lines.length ? lines.join("\n") : "Pi Fleet is connected, but no other live sessions were found.";
  const text = snapshot.discoveryIssues?.length
    ? `${peerText}\nDiscovery reported ${snapshot.discoveryIssues.length} bounded transport issue(s); inspect tool details before retrying.`
    : peerText;
  const discoveryIssues = snapshot.discoveryIssues?.map(({ code, sessionId, endpointId }) => ({
    code,
    ...(sessionId ? { sessionId } : {}),
    ...(endpointId ? { endpointId } : {}),
  }));
  return toolResult(text, {
    connected: true,
    peers,
    truncated: snapshot.peers.length > peers.length,
    ...(discoveryIssues ? { discoveryIssues } : {}),
    ...(snapshot.discoverySaturated ? { discoverySaturated: true } : {}),
  });
}

function deliveryResult(result: { message: FleetMessage; acknowledgement: FleetDeliveryAck }, sessionId: string) {
  if (!result.acknowledgement.accepted) {
    const code = result.acknowledgement.code ? ` [${result.acknowledgement.code}]` : "";
    const retry = result.acknowledgement.retryAfterMs
      ? ` Retry after about ${result.acknowledgement.retryAfterMs}ms.`
      : "";
    throw new Error(
      `Pi Fleet session ${safeTerminalLine(sessionId)} rejected the message${code}: ${safeTerminalLine(result.acknowledgement.error ?? "unknown reason")}.${retry}`,
    );
  }
  const duplicate = result.acknowledgement.duplicate;
  return toolResult(
    `Pi Fleet session ${safeTerminalLine(sessionId)} accepted message ${safeTerminalLine(result.message.id)}${duplicate ? " as an already-seen duplicate" : ""}. This does not prove remote task completion.`,
    { sessionId, messageId: result.message.id, accepted: true, duplicate },
  );
}
