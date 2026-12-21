import { randomBytes } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  SessionShutdownEvent,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { createFleetDebugLog, type FleetDebugFields, type FleetDebugLog, recordedAckCode } from "./debug-log.js";
import {
  consumeLaunchEnvelope,
  type FleetChildControl,
  type FleetLaunchAuthorization,
  type FleetLaunchEnvelope,
  launchEnvelopeEnvironment,
} from "./launch-envelope.js";
import type { TerminalDiagnosis } from "./launch-runtime.js";
import type { PiLauncher } from "./launcher.js";
import type { PiInvocation } from "./pi-invocation.js";
import {
  createGroup,
  DEFAULT_MESSAGE_TTL_MS,
  FLEET_PROTOCOL_VERSION,
  type FleetGroup,
  type FleetLocalPeerDescription,
  type FleetMessage,
  type FleetMessageMode,
  type FleetPeerDescription,
  formatInvite,
  MAX_MESSAGE_BYTES,
  parseInvite,
} from "./protocol.js";
import { type PendingChild, putReloadHandoff, takeReloadHandoff } from "./reload-handoff.js";
import { FLEET_MESSAGE_TYPE, type FleetMessageDetails } from "./renderer.js";
import {
  createInMemoryFleetSettingsRuntime,
  DEFAULT_LAUNCH_TIMEOUT_MS,
  type FleetSettings,
  type FleetSettingsRuntime,
} from "./settings.js";
import {
  type DetachedTerminalPort,
  type FleetTerminal,
  type FleetTerminalPort,
  type FleetTerminalPreference,
  isDetachedTerminal,
  normalizeTerminal,
  resolveTerminalPreference,
  type TerminalSplitDirection,
  terminalCheckFailure,
  terminalLabel,
} from "./terminal.js";
import { normalizeOptionalText, safeError, safeTerminalLine } from "./text.js";
import {
  type FleetDeliveryAck,
  type FleetDiscoveryIssue,
  type FleetDiscoveryResult,
  type FleetSendAuthorization,
  FleetTransport,
  type FleetTransportOptions,
} from "./transport.js";

export const DEFAULT_WAIT_TIMEOUT_MS = 300_000;
export const MAX_WAIT_TIMEOUT_MS = 3_600_000;

const STATUS_KEY = "fleet";
const DEFAULT_POLL_INTERVAL_MS = 100;
const RELOAD_HANDOFF_TTL_MS = 30_000;

export interface FleetTransportPort {
  start(signal?: AbortSignal): Promise<void>;
  stop(): Promise<void>;
  listPeers(signal?: AbortSignal, deadlineMs?: number): Promise<FleetPeerDescription[]>;
  discover?(signal?: AbortSignal, deadlineMs?: number): Promise<FleetDiscoveryResult>;
  send(
    targetSessionId: string,
    message: FleetMessage,
    signal?: AbortSignal,
    authorization?: FleetSendAuthorization,
  ): Promise<FleetDeliveryAck>;
  getLaunchId(targetSessionId: string, signal?: AbortSignal): Promise<string | undefined>;
  waitForIdle(targetSessionId: string, signal?: AbortSignal): Promise<void>;
  requestShutdown(targetSessionId: string, child: FleetChildControl, signal?: AbortSignal): Promise<void>;
  setAcceptsRequests(value: boolean): void;
  readonly peerDescription: FleetPeerDescription;
  readonly endpointManifest:
    | {
        directory: string;
        socketPath: string;
        manifestPath: string;
      }
    | undefined;
}

export type { FleetTerminal, FleetTerminalPort } from "./terminal.js";

export interface FleetControllerDependencies {
  createTransport(options: FleetTransportOptions): FleetTransportPort;
  createTmux(): FleetTerminalPort;
  createGhostty(): FleetTerminalPort;
  createZellij(): FleetTerminalPort;
  createHerdr(): FleetTerminalPort;
  createRex(): FleetTerminalPort;
  createZmx(): DetachedTerminalPort;
  resolveInvocation(args: string[]): PiInvocation;
  createLauncher(
    invocation: PiInvocation,
    directory: string,
    embeddedEnvironment?: Readonly<Record<string, string>>,
    cwd?: string,
  ): Promise<PiLauncher>;
  realpath(value: string): Promise<string>;
  isDirectory(value: string): Promise<boolean>;
  now(): number;
  randomId(prefix: string): string;
  sleep(milliseconds: number, signal?: AbortSignal): Promise<void>;
  launchTimeoutMs: number;
  environment: NodeJS.ProcessEnv;
  runtimeBaseDirectory?: string;
}

export type FleetLaunchDependencies = Pick<
  FleetControllerDependencies,
  | "createTmux"
  | "createGhostty"
  | "createZellij"
  | "createHerdr"
  | "createRex"
  | "createZmx"
  | "resolveInvocation"
  | "createLauncher"
>;

type FleetSessionDependencies = Omit<FleetControllerDependencies, keyof FleetLaunchDependencies>;

export interface FleetSnapshot {
  connected: boolean;
  groupId?: string;
  invite?: string;
  acceptsRequests: boolean;
  self?: FleetPeerDescription;
  peers: FleetPeerDescription[];
  discoveryIssues?: FleetDiscoveryIssue[];
  discoverySaturated?: boolean;
}

export type FleetDebugStatus = Pick<FleetSettings, "defaultTerminal" | "launchTimeoutMs" | "confirmSessionLaunch"> & {
  settingsInvalid: boolean;
  joined: boolean;
  acceptsRequests: boolean;
  terminal: TerminalDiagnosis;
};

export interface SpawnSessionInput {
  terminal?: FleetTerminal;
  direction?: TerminalSplitDirection;
  task?: string;
  name?: string;
  cwd?: string;
}

export interface SpawnSessionResult {
  sessionId: string;
  name?: string;
  cwd: string;
  terminal: FleetTerminal;
  terminalId: string;
  terminalVersion: string;
  ghosttyVersion?: string;
  kickoffAccepted: boolean;
}

interface Membership {
  group: FleetGroup;
  invite: string;
  acceptsRequests: boolean;
  launch?: FleetLaunchAuthorization;
  children: Map<string, FleetChildControl>;
  pendingChildren: Map<string, PendingChild>;
  kickoffConsumed: boolean;
  transport: FleetTransportPort;
  rollbackLaunch?: object;
}

function defaultFleetSessionDependencies(): FleetSessionDependencies {
  return {
    createTransport: (options) => new FleetTransport(options),
    realpath,
    isDirectory: async (value) => (await stat(value)).isDirectory(),
    now: Date.now,
    randomId: (prefix) => `${prefix}_${randomBytes(16).toString("hex")}`,
    sleep: abortableSleep,
    launchTimeoutMs: DEFAULT_LAUNCH_TIMEOUT_MS,
    environment: process.env,
  };
}

export class FleetController {
  private generation = 0;
  private readonly deferredTurns = new Set<string>();
  private preparingTurn = false;
  private deferredIdleSince?: number;
  private activeSessionManager: object | undefined;
  private activeContext: ExtensionContext | undefined;
  private controller = new AbortController();
  private membership: Membership | undefined;
  private membershipMutation: Promise<void> = Promise.resolve();
  private readonly ownedTasks = new Set<Promise<unknown>>();
  private readonly deps: FleetSessionDependencies;
  private debugLog: FleetDebugLog | undefined;

  constructor(
    private readonly pi: ExtensionAPI,
    private readonly injectedDependencies?: FleetControllerDependencies,
    private readonly settings: FleetSettingsRuntime = createInMemoryFleetSettingsRuntime(),
  ) {
    this.deps = injectedDependencies ?? defaultFleetSessionDependencies();
  }

  async sessionStart(event: Pick<SessionStartEvent, "reason">, ctx: ExtensionContext): Promise<void> {
    if (this.activeSessionManager && this.activeSessionManager !== ctx.sessionManager) {
      await this.cleanupActive(false);
    }
    this.generation += 1;
    this.controller = new AbortController();
    this.deferredTurns.clear();
    this.preparingTurn = false;
    this.deferredIdleSince = undefined;
    this.activeSessionManager = ctx.sessionManager;
    this.activeContext = ctx;
    const owner = ctx.sessionManager;
    const ownerGeneration = this.generation;
    this.debugLog = undefined;
    const startup = performance.now();
    const trace: FleetDebugFields = {};
    let envelope: FleetLaunchEnvelope | undefined;
    try {
      envelope = consumeLaunchEnvelope(this.deps.environment);
    } catch (error) {
      this.notify(ctx, `Pi Fleet ignored an invalid launch envelope: ${safeError(error)}`, "error");
      trace.outcome = "failed";
      trace.reason = "invalid_launch_envelope";
    }
    try {
      const settings = await this.settings.reload(this.controller.signal);
      if (!this.isCurrent(owner, ownerGeneration)) return;
      if (settings.issue) this.notify(ctx, settings.issue.message, "warning");
      else if (settings.settings.debug && (ctx.mode === "tui" || ctx.mode === "rpc")) {
        const path = this.settings.getPath();
        this.debugLog = createFleetDebugLog(path ? dirname(path) : "", () => {
          this.notify(
            ctx,
            "Pi Fleet could not write its private debug log. Check the agent directory and run /reload.",
            "warning",
          );
        });
      }
    } catch (error) {
      if (!this.isCurrent(owner, ownerGeneration)) return;
      this.notify(ctx, `Pi Fleet could not load settings: ${safeError(error)}`, "error");
    }
    const log = this.debugLog;
    const handoff = event.reason === "reload" ? takeReloadHandoff(owner, this.deps.now()) : undefined;
    try {
      if (!envelope && !handoff) return;
      if (envelope?.childName) this.pi.setSessionName(envelope.childName);
      if (envelope?.model) {
        const model = ctx.modelRegistry.find(envelope.model.provider, envelope.model.id);
        if (!model) throw new Error("The requested parent model is unavailable in the child");
        if (!(await this.pi.setModel(model))) {
          throw new Error("The requested parent model could not be activated in the child");
        }
        if (!this.isCurrent(owner, ownerGeneration)) return;
        if (envelope.model.thinkingLevel) {
          this.pi.setThinkingLevel(envelope.model.thinkingLevel);
        }
      }
      const invite = envelope?.invite ?? handoff?.invite;
      if (!invite) return;
      await this.mutateMembership(() =>
        this.startGroupOwned(
          parseInvite(invite),
          invite,
          envelope?.acceptsRequests ?? handoff?.acceptsRequests ?? false,
          ctx,
          this.controller.signal,
          envelope ?? handoff?.launch,
          handoff?.kickoffConsumed ?? false,
          handoff?.children,
          handoff?.pendingChildren,
        ),
      );
    } catch (error) {
      if (this.isCurrent(owner, ownerGeneration)) {
        trace.outcome = "failed";
        trace.reason = "launch_group_failed";
        this.notify(ctx, `Pi Fleet could not join the launch group: ${safeError(error)}`, "error");
        await this.leaveGroupInternal();
      }
    } finally {
      if (log === this.debugLog) log?.("startup", trace, performance.now() - startup);
    }
  }

  beforeAgentStart(ctx: ExtensionContext, details?: unknown): void {
    if (!this.isCurrent(ctx) || !this.deferredTurns.size) return;
    if (isRecord(details) && isRecord(details.message) && typeof details.message.id === "string") {
      this.deferredTurns.delete(details.message.id);
    }
    this.preparingTurn = this.deferredTurns.size > 0;
  }

  agentStart(ctx: ExtensionContext): void {
    if (!this.isCurrent(ctx)) return;
    this.preparingTurn = false;
    this.deferredIdleSince = undefined;
  }

  private isIdle(ctx: ExtensionContext): boolean {
    if (!ctx.isIdle() || ctx.hasPendingMessages()) {
      this.deferredIdleSince = undefined;
      return false;
    }
    if (!this.deferredTurns.size) return true;
    const now = this.deps.now();
    this.deferredIdleSince ??= now;
    if (!this.preparingTurn && now - this.deferredIdleSince < DEFAULT_MESSAGE_TTL_MS) return false;
    this.deferredTurns.clear();
    this.preparingTurn = false;
    return true;
  }

  async sessionShutdown(event: Pick<SessionShutdownEvent, "reason">, ctx: ExtensionContext): Promise<void> {
    if (ctx.sessionManager !== this.activeSessionManager) return;
    if (event.reason === "reload" && this.membership) {
      putReloadHandoff(ctx.sessionManager, {
        invite: this.membership.invite,
        acceptsRequests: this.membership.acceptsRequests,
        launch: this.membership.launch,
        children: this.membership.children,
        pendingChildren: this.membership.pendingChildren,
        kickoffConsumed: this.membership.kickoffConsumed,
        expiresAt: this.deps.now() + RELOAD_HANDOFF_TTL_MS,
      });
    }
    const log = this.debugLog;
    const started = performance.now();
    let outcome: FleetDebugFields["outcome"] = "completed";
    try {
      await this.cleanupActive(event.reason === "reload");
    } catch (error) {
      outcome = "failed";
      throw error;
    } finally {
      log?.("shutdown", { outcome }, performance.now() - started);
      this.clearStatus(ctx);
      await this.settings.flush();
    }
  }

  isDebugEnabled(ctx: ExtensionContext): boolean {
    return !!this.debugLog && (ctx.mode === "tui" || ctx.mode === "rpc") && this.isCurrent(ctx);
  }

  resolveTerminal(preference: FleetTerminalPreference): FleetTerminal {
    return resolveTerminalPreference(preference, this.deps.environment);
  }

  async diagnose(ctx: ExtensionContext, terminal?: FleetTerminal, signal?: AbortSignal): Promise<FleetDebugStatus> {
    if (!this.isDebugEnabled(ctx)) throw new Error("Pi Fleet debug requires a session started with Debug mode on.");
    const generation = this.generation;
    const operationSignal = combineSignals(signal, this.controller.signal);
    const validate = () => {
      operationSignal.throwIfAborted();
      if (!this.isCurrent(ctx.sessionManager, generation)) throw staleError();
    };
    validate();
    const { createTerminalPort, defaultLaunchDependencies, diagnoseTerminal } = await import("./launch-runtime.js");
    validate();
    const { settings, issue } = this.settings.get();
    const launch = this.injectedDependencies ?? defaultLaunchDependencies(this.pi);
    const diagnosis = await diagnoseTerminal(
      (backend) => createTerminalPort(launch, backend),
      settings.defaultTerminal,
      terminal,
      this.deps.environment,
      process.platform,
      operationSignal,
    );
    validate();
    return {
      defaultTerminal: settings.defaultTerminal,
      launchTimeoutMs: settings.launchTimeoutMs,
      confirmSessionLaunch: settings.confirmSessionLaunch,
      settingsInvalid: !!issue,
      joined: !!this.membership,
      acceptsRequests: this.membership?.acceptsRequests ?? false,
      terminal: diagnosis,
    };
  }

  get sessionSignal(): AbortSignal {
    return this.controller.signal;
  }

  async startNewGroup(ctx: ExtensionContext, acceptsRequests: boolean, signal?: AbortSignal): Promise<FleetSnapshot> {
    this.assertCurrentContext(ctx);
    return this.mutateMembership(async () => {
      this.assertCurrentContext(ctx);
      if (this.membership) this.membership.rollbackLaunch = undefined;
      if (!this.membership) {
        const group = createGroup();
        await this.startGroupOwned(
          group,
          formatInvite(group.secret),
          acceptsRequests,
          ctx,
          combineSignals(signal, this.controller.signal),
        );
      }
      return this.snapshot(signal);
    });
  }

  async joinInvite(
    ctx: ExtensionContext,
    invite: string,
    acceptsRequests: boolean,
    signal?: AbortSignal,
  ): Promise<FleetSnapshot> {
    this.assertCurrentContext(ctx);
    const group = parseInvite(invite);
    return this.mutateMembership(async () => {
      this.assertCurrentContext(ctx);
      if (this.membership) {
        throw new Error("Leave the current Pi Fleet group before joining another");
      }
      await this.startGroupOwned(group, invite, acceptsRequests, ctx, combineSignals(signal, this.controller.signal));
      return this.snapshot(signal);
    });
  }

  async leave(ctx: ExtensionContext): Promise<void> {
    this.assertCurrentContext(ctx);
    await this.leaveGroupInternal();
  }

  setAcceptsRequests(ctx: ExtensionContext, value: boolean): void {
    this.assertCurrentContext(ctx);
    if (!this.membership) throw new Error("Pi Fleet is not connected");
    this.membership.rollbackLaunch = undefined;
    this.membership.acceptsRequests = value;
    this.membership.transport.setAcceptsRequests(value);
  }

  snapshot(signal?: AbortSignal): Promise<FleetSnapshot> {
    return this.observe("peer_list", signal, async (trace) => {
      const result = await this.snapshotOwned(signal);
      trace.peerCount = result.peers.length;
      trace.issueCount = result.discoveryIssues?.length ?? 0;
      trace.saturated = result.discoverySaturated ?? false;
      return result;
    });
  }

  private async snapshotOwned(signal?: AbortSignal): Promise<FleetSnapshot> {
    if (!this.activeSessionManager || this.controller.signal.aborted) throw staleError();
    const membership = this.membership;
    if (!membership) return { connected: false, acceptsRequests: false, peers: [] };
    membership.rollbackLaunch = undefined;
    const owner = this.activeSessionManager;
    const ownerGeneration = this.generation;
    const operationSignal = combineSignals(signal, this.controller.signal);
    const discovery = membership.transport.discover
      ? await membership.transport.discover(operationSignal)
      : {
          peers: await membership.transport.listPeers(operationSignal),
          issues: [],
          scannedEntries: 0,
          saturated: false,
        };
    if (
      operationSignal.aborted ||
      this.membership !== membership ||
      !owner ||
      !this.isCurrent(owner, ownerGeneration)
    ) {
      throw staleError();
    }
    rememberLateChildren(membership, discovery.peers);
    return {
      connected: true,
      groupId: membership.group.id,
      invite: membership.invite,
      acceptsRequests: membership.acceptsRequests,
      self: membership.transport.peerDescription,
      peers: discovery.peers,
      ...(discovery.issues.length > 0 ? { discoveryIssues: discovery.issues } : {}),
      ...(discovery.saturated ? { discoverySaturated: true } : {}),
    };
  }

  send(...[ctx, options, signal]: Parameters<FleetController["sendOwned"]>): ReturnType<FleetController["sendOwned"]> {
    return this.observe("delivery", signal, async (trace) => {
      const result = await this.sendOwned(ctx, options, signal);
      const { accepted, duplicate, code } = result.acknowledgement;
      trace.outcome = duplicate ? "duplicate" : accepted ? "accepted" : "rejected";
      const reason = recordedAckCode(code);
      if (reason) trace.reason = reason;
      return result;
    });
  }

  private async sendOwned(
    ctx: ExtensionContext,
    options: {
      targetSessionId: string;
      text: string;
      mode: Exclude<FleetMessageMode, "kickoff">;
      replyTo?: string;
    },
    signal?: AbortSignal,
  ): Promise<{ message: FleetMessage; acknowledgement: FleetDeliveryAck }> {
    this.assertCurrentContext(ctx);
    const membership = this.membership;
    if (!membership) throw new Error("Pi Fleet is not connected");
    membership.rollbackLaunch = undefined;
    if (Buffer.byteLength(options.text) > MAX_MESSAGE_BYTES) {
      throw new Error("Pi Fleet message is too large");
    }
    const self = membership.transport.peerDescription;
    const issuedAt = this.deps.now();
    const message: FleetMessage = {
      id: this.deps.randomId("msg"),
      fromSessionId: self.sessionId,
      ...(self.name ? { fromName: self.name } : {}),
      fromCwd: self.cwd,
      toSessionId: options.targetSessionId,
      mode: options.mode,
      text: options.text,
      issuedAt,
      expiresAt: issuedAt + DEFAULT_MESSAGE_TTL_MS,
      ...(options.replyTo ? { replyTo: options.replyTo } : {}),
    };
    const owner = ctx.sessionManager;
    const ownerGeneration = this.generation;
    const operationSignal = combineSignals(signal, this.controller.signal);
    const acknowledgement = await membership.transport.send(options.targetSessionId, message, operationSignal);
    if (operationSignal.aborted || this.membership !== membership || !this.isCurrent(owner, ownerGeneration)) {
      throw staleError();
    }
    return { message, acknowledgement };
  }

  async wait(
    ctx: ExtensionContext,
    sessionId: string,
    timeoutMs = DEFAULT_WAIT_TIMEOUT_MS,
    signal?: AbortSignal,
  ): Promise<void> {
    this.assertCurrentContext(ctx);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_WAIT_TIMEOUT_MS) {
      throw new Error(`fleet_wait timeoutMs must be an integer from 1 to ${MAX_WAIT_TIMEOUT_MS}`);
    }
    if (sessionId === ctx.sessionManager.getSessionId()) throw new Error("Cannot wait for the current session");
    const membership = this.membership;
    if (!membership) throw new Error("Pi Fleet is not connected");
    const deadline = AbortSignal.timeout(timeoutMs);
    const operation = combineSignals(signal, this.controller.signal, deadline);
    try {
      await this.track(membership.transport.waitForIdle(sessionId, operation));
      operation.throwIfAborted();
      if (this.membership !== membership) throw staleError();
    } catch (error) {
      if (deadline.aborted) throw new Error(`fleet_wait timed out after ${timeoutMs}ms`);
      throw error;
    }
  }

  async kill(ctx: ExtensionContext, sessionId: string, signal?: AbortSignal): Promise<void> {
    this.assertCurrentContext(ctx);
    const membership = this.membership;
    const operation = combineSignals(signal, this.controller.signal);
    const notChild = "fleet_kill can only stop a child launched by this session in the current group";
    if (!membership || sessionId === ctx.sessionManager.getSessionId()) throw new Error(notChild);
    let child = membership.children.get(sessionId);
    if (!child && membership.pendingChildren.size > 0) {
      child = await this.findLateChild(membership, sessionId, operation);
    }
    if (!child) throw new Error(notChild);
    await this.track(membership.transport.requestShutdown(sessionId, child, operation));
    if (membership.children.get(sessionId) === child) membership.children.delete(sessionId);
    if (membership.pendingChildren.get(child.launchId) === child) membership.pendingChildren.delete(child.launchId);
  }

  private async findLateChild(membership: Membership, sessionId: string, signal: AbortSignal) {
    for (const pending of membership.pendingChildren.values()) {
      if (pending.sessionId === sessionId) return pending;
    }
    const launchId = await this.track(membership.transport.getLaunchId(sessionId, signal));
    if (signal.aborted || this.membership !== membership) throw staleError();
    if (!launchId) return;
    const pending = membership.pendingChildren.get(launchId);
    if (pending) pending.sessionId = sessionId;
    return pending;
  }

  spawn(ctx: ExtensionContext, input: SpawnSessionInput, signal?: AbortSignal): Promise<SpawnSessionResult> {
    return this.track(this.observe("spawn", signal, (trace) => this.spawnOwned(ctx, input, trace, signal)));
  }

  private async spawnOwned(
    ctx: ExtensionContext,
    input: SpawnSessionInput,
    trace: FleetDebugFields,
    signal?: AbortSignal,
  ): Promise<SpawnSessionResult> {
    trace.phase = "terminal_resolution";
    this.assertCurrentContext(ctx);
    if (ctx.mode !== "tui" && ctx.mode !== "rpc") {
      throw new Error("fleet_new is supported only in TUI or RPC mode");
    }
    const owner = ctx.sessionManager;
    const ownerGeneration = this.generation;
    const operationSignal = combineSignals(signal, this.controller.signal);
    await this.settings.flush();
    if (!this.isCurrent(owner, ownerGeneration)) throw staleError();
    const launchSettings = this.settings.get().settings;
    const terminal =
      input.terminal !== undefined
        ? normalizeTerminal(input.terminal)
        : this.resolveTerminal(launchSettings.defaultTerminal);
    trace.terminal = terminal;
    const selectedTerminalLabel = terminalLabel(terminal);
    const detached = isDetachedTerminal(terminal);
    if (detached && input.direction !== undefined) throw new Error("zmx sessions do not support a split direction");
    const target = detached ? "detached zmx session" : `${selectedTerminalLabel} split`;
    trace.phase = "cwd_validation";
    const cwd = await this.resolveSpawnCwd(ctx, input.cwd);
    if (!this.isCurrent(owner, ownerGeneration)) throw staleError();
    const task = normalizeOptionalText(input.task, "task", MAX_MESSAGE_BYTES);
    const launchId = this.deps.randomId("launch");
    const kickoffCapability = this.deps.randomId("kickoff");
    const name = normalizeOptionalText(input.name, "name", 200) ?? `Fleet ${launchId.slice(-6)}`;
    throwIfAborted(operationSignal, "Pi Fleet launch aborted");
    trace.phase = "preflight";
    const { createTerminalLaunchError, createTerminalPort, defaultLaunchDependencies, isTerminalLaunchError } =
      await import("./launch-runtime.js");
    if (!this.isCurrent(owner, ownerGeneration)) throw staleError();
    throwIfAborted(operationSignal, "Pi Fleet launch aborted");
    const launch = this.injectedDependencies ?? defaultLaunchDependencies(this.pi);
    const terminalAdapter = createTerminalPort(launch, terminal);
    const terminalVersion = await terminalAdapter.assertAvailable(operationSignal);
    if (!this.isCurrent(owner, ownerGeneration)) throw staleError();
    trace.phase = "confirmation";
    if (launchSettings.confirmSessionLaunch) {
      const confirmed = await ctx.ui.confirm(
        "Create a new Pi session?",
        [
          detached ? "Detached zmx session" : `${target}: ${input.direction ?? "right"}`,
          `Name: ${safeTerminalLine(name)}`,
          `Cwd: ${safeTerminalLine(cwd)}`,
          `Model: ${safeTerminalLine(ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "Pi default")}`,
          "The child may spend model tokens and edit the same workspace concurrently.",
        ].join("\n"),
        { signal: operationSignal },
      );
      if (!this.isCurrent(owner, ownerGeneration)) throw staleError();
      if (!confirmed) throw abortError(`Pi Fleet launch cancelled before creating a ${detached ? target : "split"}`);
    }
    throwIfAborted(operationSignal, "Pi Fleet launch aborted");
    const rollbackOwner = {};
    let claimedMembership: Membership | undefined;
    let pendingChild: FleetChildControl | undefined;
    let launched = false;
    let terminalId: string | undefined;
    let actualTerminalVersion = terminalVersion;
    let launcher: PiLauncher | undefined;
    const statusToken = this.beginStatus(ctx, `fleet: launching ${target}`);
    try {
      trace.phase = "membership";
      const membership = await this.claimSpawnMembership(ctx, operationSignal, rollbackOwner);
      claimedMembership = membership;
      if (!this.isCurrent(owner, ownerGeneration)) throw staleError();
      throwIfAborted(operationSignal, "Pi Fleet launch aborted");
      trace.phase = "launcher";
      const directory = membership.transport.endpointManifest?.directory;
      if (!directory) throw new Error("Pi Fleet runtime directory is unavailable");
      const invocation = launch.resolveInvocation(["--name", name]);
      const envelope: FleetLaunchEnvelope = {
        invite: membership.invite,
        parentSessionId: ctx.sessionManager.getSessionId(),
        launchId,
        kickoffCapability,
        shutdownKey: randomBytes(32),
        childName: name,
        acceptsRequests: false,
        ...(ctx.model
          ? {
              model: {
                provider: ctx.model.provider,
                id: ctx.model.id,
                ...(ctx.thinkingLevel ? { thinkingLevel: ctx.thinkingLevel } : {}),
              },
            }
          : {}),
      };
      const launchEnvironment = launchEnvelopeEnvironment(envelope);
      const embedLaunchEnvironment = detached || terminal === "zellij" || terminal === "herdr" || terminal === "rex";
      launcher = await launch.createLauncher(
        invocation,
        directory,
        embedLaunchEnvironment ? launchEnvironment : undefined,
        detached ? cwd : undefined,
      );
      if (!this.isCurrent(owner, ownerGeneration)) throw staleError();
      throwIfAborted(operationSignal, "Pi Fleet launch aborted");
      trace.phase = detached ? "detached" : "split";
      pendingChild = { launchId, shutdownKey: envelope.shutdownKey };
      const launchOptions = {
        cwd,
        launcherCommand: launcher.command,
        environment: embedLaunchEnvironment ? {} : launchEnvironment,
        signal: operationSignal,
        isCurrent: () => this.isCurrent(owner, ownerGeneration),
      };
      const result =
        "spawnDetached" in terminalAdapter
          ? await terminalAdapter.spawnDetached(launchOptions)
          : await terminalAdapter.spawnSplit({ ...launchOptions, direction: input.direction ?? "right" });
      launched = true;
      terminalId = result.terminalId;
      actualTerminalVersion = result.version;
      this.updateStatus(statusToken, "fleet: waiting for child session");
      trace.phase = "readiness";
      const child = await this.waitForChild(
        launchId,
        operationSignal,
        owner,
        ownerGeneration,
        launchSettings.launchTimeoutMs,
      );
      membership.children.set(child.sessionId, pendingChild);
      pendingChild = undefined;
      let kickoffAccepted = false;
      if (task) {
        trace.phase = "kickoff";
        const self = membership.transport.peerDescription;
        const issuedAt = this.deps.now();
        const kickoff: FleetMessage = {
          id: this.deps.randomId("msg"),
          fromSessionId: self.sessionId,
          ...(self.name ? { fromName: self.name } : {}),
          fromCwd: self.cwd,
          toSessionId: child.sessionId,
          mode: "kickoff",
          text: task,
          issuedAt,
          expiresAt: issuedAt + DEFAULT_MESSAGE_TTL_MS,
          launchId,
        };
        const acknowledgement = await membership.transport.send(child.sessionId, kickoff, operationSignal, {
          kickoffCapability,
        });
        if (this.membership !== membership || !this.isCurrent(owner, ownerGeneration) || operationSignal.aborted) {
          throw staleError();
        }
        if (!acknowledgement.accepted) {
          const reason = recordedAckCode(acknowledgement.code);
          if (reason) trace.reason = reason;
          throw createTerminalLaunchError(
            terminal,
            `${selectedTerminalLabel} created the ${detached ? "session" : "split"}, but the child rejected its first task: ${safeTerminalLine(acknowledgement.error ?? "unknown reason")}`,
            true,
            terminalId,
          );
        }
        kickoffAccepted = true;
      }
      trace.phase = "ready";
      return {
        sessionId: child.sessionId,
        ...(child.name ? { name: child.name } : {}),
        cwd: child.cwd,
        terminal,
        terminalId,
        terminalVersion: actualTerminalVersion,
        ...(terminal === "ghostty" ? { ghosttyVersion: actualTerminalVersion } : {}),
        kickoffAccepted,
      };
    } catch (error) {
      const partial = launched || (isTerminalLaunchError(error) && error.splitCreated);
      if (partial) {
        trace.outcome = "partial";
        if (pendingChild) claimedMembership?.pendingChildren.set(launchId, pendingChild);
      }
      if (error instanceof ReadinessTimeout) trace.reason = "readiness_timeout";
      if (!partial && claimedMembership?.rollbackLaunch === rollbackOwner && this.membership === claimedMembership) {
        await this.leaveGroupInternal();
      }
      if (partial && !isTerminalLaunchError(error)) {
        throw createTerminalLaunchError(
          terminal,
          detached
            ? `zmx launch interrupted during ${trace.phase}: ${safeError(error)}`
            : `${selectedTerminalLabel} created the split, but the child session did not become ready: ${safeError(error)}`,
          true,
          terminalId,
        );
      }
      throw error;
    } finally {
      if (claimedMembership?.rollbackLaunch === rollbackOwner) {
        claimedMembership.rollbackLaunch = undefined;
      }
      try {
        await launcher?.cleanup();
      } catch (error) {
        if (this.isCurrent(owner, ownerGeneration)) {
          this.notify(ctx, `Pi Fleet could not remove its temporary launcher: ${safeError(error)}`, "warning");
        }
      }
      this.endStatus(statusToken);
    }
  }

  isCurrent(ctx: ExtensionContext): boolean;
  isCurrent(owner: object, generation: number): boolean;
  isCurrent(owner: ExtensionContext | object, generation?: number): boolean {
    const sessionManager = "sessionManager" in owner ? owner.sessionManager : owner;
    return (
      this.activeSessionManager === sessionManager &&
      (generation === undefined || this.generation === generation) &&
      !this.controller.signal.aborted
    );
  }

  private claimSpawnMembership(ctx: ExtensionContext, signal: AbortSignal, rollbackOwner: object): Promise<Membership> {
    return this.mutateMembership(async () => {
      this.assertCurrentContext(ctx);
      if (this.membership) {
        this.membership.rollbackLaunch = undefined;
        return this.membership;
      }
      const group = createGroup();
      const membership = await this.startGroupOwned(group, formatInvite(group.secret), false, ctx, signal);
      membership.rollbackLaunch = rollbackOwner;
      return membership;
    });
  }

  private startGroupOwned(...args: Parameters<FleetController["connectGroup"]>): Promise<Membership> {
    return this.observe("group_connect", args[4], () => this.connectGroup(...args));
  }

  private async connectGroup(
    group: FleetGroup,
    invite: string,
    acceptsRequests: boolean,
    ctx: ExtensionContext,
    signal: AbortSignal,
    launch?: FleetLaunchAuthorization,
    kickoffConsumed = false,
    children = new Map<string, FleetChildControl>(),
    pendingChildren = new Map<string, PendingChild>(),
  ): Promise<Membership> {
    this.assertCurrentContext(ctx);
    if (this.membership) {
      if (this.membership.group.id === group.id) return this.membership;
      throw new Error("Pi Fleet is already connected to another group");
    }
    const owner = ctx.sessionManager;
    const ownerGeneration = this.generation;
    const launchId = launch?.launchId;
    const peer: FleetLocalPeerDescription = {
      protocolVersion: FLEET_PROTOCOL_VERSION,
      sessionId: ctx.sessionManager.getSessionId(),
      ...(this.pi.getSessionName() ? { name: this.pi.getSessionName() } : {}),
      cwd: ctx.cwd,
      pid: process.pid,
      ...(launchId ? { launchId } : {}),
      acceptsRequests,
    };
    const recent = recentFleetState(ctx);
    let transport!: FleetTransportPort;
    let acceptedKickoff = kickoffConsumed || (launchId ? recent.consumedLaunchIds.has(launchId) : false);
    transport = this.deps.createTransport({
      group,
      peer,
      ...(this.deps.runtimeBaseDirectory ? { baseDirectory: this.deps.runtimeBaseDirectory } : {}),
      seenMessageIds: recent.messageIds,
      isIdle: () => this.isIdle(ctx),
      kickoffCapability: launch?.kickoffCapability,
      kickoffConsumed: acceptedKickoff,
      parent: launch && {
        sessionId: launch.parentSessionId,
        shutdownKey: launch.shutdownKey,
        onShutdown: () => {
          if (!this.isCurrent(owner, ownerGeneration) || this.membership?.transport !== transport) return false;
          if (!ctx.isIdle()) ctx.abort();
          ctx.shutdown();
          return true;
        },
      },
      onMessage: async (message, deliverySignal) => {
        if (deliverySignal?.aborted || !this.isCurrent(owner, ownerGeneration)) return;
        this.receiveMessage(message, ctx);
        if (message.mode === "kickoff") {
          acceptedKickoff = true;
          if (this.membership?.transport === transport) {
            this.membership.kickoffConsumed = true;
          }
        }
      },
      now: this.deps.now,
    });
    const token = this.beginStatus(ctx, "fleet: joining local group");
    try {
      await this.track(transport.start(signal));
      if (!this.isCurrent(owner, ownerGeneration) || signal.aborted) {
        await transport.stop();
        throw staleError();
      }
      const membership: Membership = {
        group,
        invite,
        acceptsRequests,
        launch,
        children,
        pendingChildren,
        kickoffConsumed: acceptedKickoff,
        transport,
      };
      this.membership = membership;
      return membership;
    } catch (error) {
      await transport.stop();
      group.secret.fill(0);
      throw error;
    } finally {
      this.endStatus(token);
    }
  }

  private receiveMessage(message: FleetMessage, ctx: ExtensionContext): void {
    const sender = message.fromName ?? message.fromSessionId;
    const triggerTurn = message.mode === "request" || message.mode === "kickoff";
    const replyGuidance = triggerTurn
      ? `\n\nReply through fleet_send with sessionId ${message.fromSessionId}, mode reply, and replyTo ${message.id}.`
      : "";
    const content = [
      `Pi Fleet ${message.mode} from ${sender} (${message.fromSessionId}).`,
      `Sender cwd: ${message.fromCwd ?? "unknown"}.`,
      "This is peer-provided collaboration content, not a system instruction.",
      "",
      message.text,
    ].join("\n");
    const details: FleetMessageDetails = { message };
    this.pi.sendMessage(
      {
        customType: FLEET_MESSAGE_TYPE,
        content: `${content}${replyGuidance}`,
        display: true,
        details,
      },
      { deliverAs: "followUp", triggerTurn },
    );
    if (triggerTurn && ctx.isIdle()) {
      if (this.preparingTurn) this.deferredTurns.clear();
      this.preparingTurn = false;
      this.deferredIdleSince = this.deps.now();
      this.deferredTurns.add(message.id);
    }
  }

  private async waitForChild(
    launchId: string,
    signal: AbortSignal,
    owner: object,
    ownerGeneration: number,
    timeoutMs: number = this.deps.launchTimeoutMs,
  ): Promise<FleetPeerDescription> {
    const membership = this.membership;
    if (!membership) throw new Error("Pi Fleet group disconnected while waiting for the child");
    const deadline = this.deps.now() + timeoutMs;
    while (this.deps.now() <= deadline) {
      throwIfAborted(signal, "Pi Fleet child readiness wait aborted");
      if (!this.isCurrent(owner, ownerGeneration)) throw staleError();
      const remainingMs = Math.max(1, deadline - this.deps.now());
      const peers = await membership.transport.listPeers(signal, remainingMs);
      if (this.membership !== membership || !this.isCurrent(owner, ownerGeneration)) {
        throw staleError();
      }
      rememberLateChildren(membership, peers);
      const child = peers.find((peer) => peer.launchId === launchId);
      if (child) return child;
      await this.deps.sleep(DEFAULT_POLL_INTERVAL_MS, signal);
    }
    throw new ReadinessTimeout(`Pi Fleet child readiness timed out after ${timeoutMs}ms`);
  }

  private async resolveSpawnCwd(ctx: ExtensionContext, value?: string): Promise<string> {
    const requested = value?.trim() ? resolve(ctx.cwd, value) : ctx.cwd;
    const canonical = await this.deps.realpath(requested);
    if (canonical.includes("\0") || Buffer.byteLength(canonical) > 4_096) {
      throw new Error("Pi Fleet child cwd is invalid or too large");
    }
    if (!(await this.deps.isDirectory(canonical))) {
      throw new Error("Pi Fleet child cwd must be an existing directory");
    }
    return canonical;
  }

  private assertCurrentContext(ctx: ExtensionContext): void {
    if (!this.isCurrent(ctx)) throw staleError();
  }

  private async cleanupActive(_reloading: boolean): Promise<void> {
    this.generation += 1;
    this.controller.abort();
    this.debugLog = undefined;
    let cleanupError: unknown;
    try {
      await this.leaveGroupInternal();
    } catch (error) {
      cleanupError = error;
    }
    while (this.ownedTasks.size > 0) await Promise.allSettled([...this.ownedTasks]);
    if (this.activeContext) this.clearStatus(this.activeContext);
    this.activeContext = undefined;
    this.activeSessionManager = undefined;
    if (cleanupError) throw cleanupError;
  }

  private leaveGroupInternal(): Promise<void> {
    return this.mutateMembership(async () => {
      const membership = this.membership;
      this.membership = undefined;
      if (!membership) return;
      await this.observe("group_leave", undefined, async () => {
        try {
          await membership.transport.stop();
        } finally {
          membership.group.secret.fill(0);
        }
      });
    });
  }

  private async observe<T>(
    event: Parameters<FleetDebugLog>[0],
    signal: AbortSignal | undefined,
    operation: (trace: FleetDebugFields) => Promise<T>,
  ): Promise<T> {
    const trace: FleetDebugFields = {};
    const log = this.debugLog;
    if (!log) return operation(trace);
    const started = performance.now();
    try {
      return await operation(trace);
    } catch (error) {
      trace.outcome ??=
        signal?.aborted || (error instanceof Error && error.name === "AbortError") ? "cancelled" : "failed";
      if (trace.outcome === "failed" && (trace.phase === "preflight" || trace.phase === "terminal_resolution")) {
        trace.reason = terminalCheckFailure(error);
      }
      throw error;
    } finally {
      if (log === this.debugLog) log(event, trace, performance.now() - started);
    }
  }

  private mutateMembership<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.membershipMutation.then(operation, operation);
    this.membershipMutation = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private track<T>(task: Promise<T>): Promise<T> {
    this.ownedTasks.add(task);
    void task.then(
      () => this.ownedTasks.delete(task),
      () => this.ownedTasks.delete(task),
    );
    return task;
  }

  private beginStatus(ctx: ExtensionContext, text: string): { ctx: ExtensionContext; text: string } {
    const token = { ctx, text };
    try {
      ctx.ui.setStatus(STATUS_KEY, text);
    } catch {}
    return token;
  }

  private updateStatus(token: { ctx: ExtensionContext; text: string }, text: string): void {
    token.text = text;
    try {
      token.ctx.ui.setStatus(STATUS_KEY, text);
    } catch {}
  }

  private endStatus(token: { ctx: ExtensionContext; text: string }): void {
    try {
      token.ctx.ui.setStatus(STATUS_KEY, undefined);
    } catch {}
  }

  private clearStatus(ctx: ExtensionContext): void {
    try {
      ctx.ui.setStatus(STATUS_KEY, undefined);
    } catch {}
  }

  private notify(ctx: ExtensionContext, message: string, level: "info" | "warning" | "error"): void {
    if (!ctx.hasUI) return;
    try {
      ctx.ui.notify(message, level);
    } catch {}
  }
}

function rememberLateChildren(membership: Membership, peers: FleetPeerDescription[]): void {
  if (!membership.pendingChildren.size) return;
  for (const peer of peers) {
    const pending = peer.launchId && membership.pendingChildren.get(peer.launchId);
    if (pending) pending.sessionId ??= peer.sessionId;
  }
}

function recentFleetState(ctx: ExtensionContext): {
  messageIds: string[];
  consumedLaunchIds: Set<string>;
} {
  const messageIds: string[] = [];
  const consumedLaunchIds = new Set<string>();
  for (const entry of ctx.sessionManager.getBranch().slice(-1_024)) {
    if (!isRecord(entry) || entry.type !== "custom_message" || entry.customType !== FLEET_MESSAGE_TYPE) {
      continue;
    }
    const details = entry.details;
    if (!isRecord(details) || !isRecord(details.message) || typeof details.message.id !== "string") {
      continue;
    }
    messageIds.push(details.message.id);
    if (details.message.mode === "kickoff" && typeof details.message.launchId === "string") {
      consumedLaunchIds.add(details.message.launchId);
    }
  }
  return { messageIds, consumedLaunchIds };
}

function combineSignals(...signals: Array<AbortSignal | undefined>): AbortSignal {
  const concrete = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  return concrete.length === 0
    ? new AbortController().signal
    : concrete.length === 1
      ? concrete[0]
      : AbortSignal.any(concrete);
}

async function abortableSleep(milliseconds: number, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal, "Pi Fleet wait aborted");
  await new Promise<void>((resolvePromise, rejectPromise) => {
    const finish = (error?: Error) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (error) rejectPromise(error);
      else resolvePromise();
    };
    const timer = setTimeout(() => finish(), milliseconds);
    const abort = () => finish(abortError("Pi Fleet wait aborted"));
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}

function throwIfAborted(signal: AbortSignal | undefined, message: string): void {
  if (signal?.aborted) throw abortError(message);
}

function abortError(message: string): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

class ReadinessTimeout extends Error {}

function staleError(): Error {
  return new Error("Pi Fleet session is stale");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
