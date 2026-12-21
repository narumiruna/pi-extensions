import { dirname } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
  SessionShutdownEvent,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { consumeLaunchEnvelope, type FleetLaunchEnvelope } from "../children/envelope.js";
import type { SpawnSessionInput, SpawnSessionResult } from "../children/launch-types.js";
import { createFleetDebugLog } from "../diagnostics/debug-log.js";
import type { FleetDebugFields } from "../diagnostics/log-fields.js";
import type { FleetSnapshot } from "../groups/membership.js";
import type { SendOptions } from "../messages/delivery.js";
import {
  createSession,
  defaultSessionDependencies,
  type FleetControllerDependencies,
  launchServices,
} from "../pi/create-session.js";
import { piHost } from "../pi/host.js";
import { createInMemoryFleetSettingsRuntime, type FleetSettings, type FleetSettingsRuntime } from "../pi/settings.js";
import { safeError } from "../safe-text.js";
import {
  type FleetTerminal,
  type FleetTerminalPreference,
  resolveTerminalPreference,
  type TerminalDiagnosis,
} from "../terminals/registry.js";
import { putReloadHandoff, takeReloadHandoff } from "./reload-handoff.js";
import { staleError } from "./session-scope.js";

export type { FleetLaunchDependencies, SpawnSessionInput, SpawnSessionResult } from "../children/launch-types.js";
export type { FleetSnapshot } from "../groups/membership.js";
export { DEFAULT_WAIT_TIMEOUT_MS, MAX_WAIT_TIMEOUT_MS } from "../messages/delivery.js";
export type { FleetTransportPort } from "../peers/connection-types.js";
export type { FleetControllerDependencies } from "../pi/create-session.js";
export type { FleetTerminal, FleetTerminalPort } from "../terminals/registry.js";

const RELOAD_HANDOFF_TTL_MS = 30_000;
type ActiveSession = ReturnType<typeof createSession> & { shutdown?: Promise<void> };

export type FleetDebugStatus = Pick<FleetSettings, "defaultTerminal" | "launchTimeoutMs" | "confirmSessionLaunch"> & {
  settingsInvalid: boolean;
  joined: boolean;
  acceptsRequests: boolean;
  terminal: TerminalDiagnosis;
};

export class FleetController {
  private active?: ActiveSession;
  private startSequence = 0;
  private readonly deps;
  private readonly services;

  constructor(
    private readonly pi: ExtensionAPI,
    injectedDependencies?: FleetControllerDependencies,
    private readonly settings: FleetSettingsRuntime = createInMemoryFleetSettingsRuntime(),
  ) {
    this.deps = injectedDependencies ?? defaultSessionDependencies();
    this.services = launchServices(pi, settings, this.deps, injectedDependencies);
  }

  private current(ctx?: ExtensionContext): ActiveSession {
    if (!this.active) throw staleError();
    this.active.scope.assertCurrent(ctx?.sessionManager);
    return this.active;
  }

  isCurrent(ctx: ExtensionContext): boolean {
    return this.active?.scope.isCurrent(ctx.sessionManager) ?? false;
  }

  get sessionSignal(): AbortSignal {
    return this.active?.scope.signal ?? AbortSignal.abort();
  }

  async sessionStart(event: Pick<SessionStartEvent, "reason">, ctx: ExtensionContext): Promise<void> {
    const sequence = ++this.startSequence;
    const previous = this.active;
    if (previous) {
      try {
        await (previous.shutdown ?? previous.close());
      } finally {
        if (this.active === previous) this.active = undefined;
      }
      if (sequence !== this.startSequence) return;
    }
    const host = piHost(this.pi, ctx);
    const session = createSession(host, this.deps, this.services);
    this.active = session;
    const { scope, groups } = session;
    const startup = performance.now();
    const trace: FleetDebugFields = {};
    let envelope: FleetLaunchEnvelope | undefined;
    try {
      envelope = consumeLaunchEnvelope(this.deps.environment);
    } catch (error) {
      host.notify(`Pi Fleet ignored an invalid launch envelope: ${safeError(error)}`, "error");
      trace.outcome = "failed";
      trace.reason = "invalid_launch_envelope";
    }
    try {
      const settings = await this.settings.reload(scope.signal);
      if (scope.signal.aborted) return;
      if (settings.issue) host.notify(settings.issue.message, "warning");
      else if (settings.settings.debug && host.interactive) {
        const path = this.settings.getPath();
        scope.debugLog = createFleetDebugLog(path ? dirname(path) : "", () => {
          host.notify(
            "Pi Fleet could not write its private debug log. Check the agent directory and run /reload.",
            "warning",
          );
        });
      }
    } catch (error) {
      if (scope.signal.aborted) return;
      host.notify(`Pi Fleet could not load settings: ${safeError(error)}`, "error");
    }
    const log = scope.debugLog;
    const handoff = event.reason === "reload" ? takeReloadHandoff(host.owner, this.deps.now()) : undefined;
    try {
      if (!envelope && !handoff) return;
      if (envelope?.childName) this.pi.setSessionName(envelope.childName);
      if (envelope?.model) {
        const model = ctx.modelRegistry.find(envelope.model.provider, envelope.model.id);
        if (!model) throw new Error("The requested parent model is unavailable in the child");
        if (!(await this.pi.setModel(model))) {
          throw new Error("The requested parent model could not be activated in the child");
        }
        if (scope.signal.aborted) return;
        if (envelope.model.thinkingLevel) {
          this.pi.setThinkingLevel(envelope.model.thinkingLevel);
        }
      }
      const invite = envelope?.invite ?? handoff?.invite;
      if (!invite) return;
      await groups.restore(
        {
          invite,
          acceptsRequests: envelope?.acceptsRequests ?? handoff?.acceptsRequests ?? false,
          launch: envelope ?? handoff?.launch,
          kickoffConsumed: handoff?.kickoffConsumed ?? false,
        },
        handoff,
      );
    } catch (error) {
      if (!scope.signal.aborted) {
        trace.outcome = "failed";
        trace.reason = "launch_group_failed";
        host.notify(`Pi Fleet could not join the launch group: ${safeError(error)}`, "error");
        await groups.leave();
      }
    } finally {
      if (log === scope.debugLog) log?.("startup", trace, performance.now() - startup);
    }
  }

  async sessionShutdown(event: Pick<SessionShutdownEvent, "reason">, ctx: ExtensionContext): Promise<void> {
    const session = this.active;
    if (!session || session.scope.host.owner !== ctx.sessionManager) return;
    if (session.shutdown) return session.shutdown;
    if (session.scope.signal.aborted) return session.close();
    session.shutdown = this.shutdown(session, event.reason === "reload");
    return session.shutdown;
  }

  private async shutdown(session: ActiveSession, reload: boolean): Promise<void> {
    const state = reload ? session.groups.handoff() : undefined;
    const handoff = state ? { ...state, expiresAt: this.deps.now() + RELOAD_HANDOFF_TTL_MS } : undefined;
    const log = session.scope.debugLog;
    const started = performance.now();
    let outcome: FleetDebugFields["outcome"] = "completed";
    try {
      await session.close();
    } catch (error) {
      outcome = "failed";
      throw error;
    } finally {
      try {
        if (handoff) putReloadHandoff(session.scope.host.owner, handoff);
        log?.("shutdown", { outcome }, performance.now() - started);
        await this.settings.flush();
      } finally {
        if (this.active === session) this.active = undefined;
      }
    }
  }

  beforeAgentStart(ctx: ExtensionContext, details?: unknown): void {
    if (this.isCurrent(ctx)) this.active?.messages.turns.beforeAgentStart(details);
  }

  agentStart(ctx: ExtensionContext): void {
    if (this.isCurrent(ctx)) this.active?.messages.turns.agentStart();
  }

  isDebugEnabled(ctx: ExtensionContext): boolean {
    return !!this.active?.scope.debugLog && (ctx.mode === "tui" || ctx.mode === "rpc") && this.isCurrent(ctx);
  }

  resolveTerminal(preference: FleetTerminalPreference): FleetTerminal {
    return resolveTerminalPreference(preference, this.deps.environment);
  }

  async diagnose(ctx: ExtensionContext, terminal?: FleetTerminal, signal?: AbortSignal): Promise<FleetDebugStatus> {
    if (!this.isDebugEnabled(ctx)) throw new Error("Pi Fleet debug requires a session started with Debug mode on.");
    const { scope, groups } = this.current(ctx);
    const operation = scope.operation(signal);
    operation.throwIfAborted();
    const runtime = await this.services.loadRuntime();
    operation.throwIfAborted();
    const { settings, issue } = this.settings.get();
    const diagnosis = await runtime.diagnose(settings.defaultTerminal, terminal, operation);
    operation.throwIfAborted();
    return {
      defaultTerminal: settings.defaultTerminal,
      launchTimeoutMs: settings.launchTimeoutMs,
      confirmSessionLaunch: settings.confirmSessionLaunch,
      settingsInvalid: !!issue,
      joined: !!groups.active,
      acceptsRequests: groups.acceptsRequests,
      terminal: diagnosis,
    };
  }

  async startNewGroup(ctx: ExtensionContext, acceptsRequests: boolean, signal?: AbortSignal): Promise<FleetSnapshot> {
    return this.current(ctx).groups.start(piHost(this.pi, ctx), acceptsRequests, signal);
  }

  async joinInvite(
    ctx: ExtensionContext,
    invite: string,
    acceptsRequests: boolean,
    signal?: AbortSignal,
  ): Promise<FleetSnapshot> {
    return this.current(ctx).groups.join(piHost(this.pi, ctx), invite, acceptsRequests, signal);
  }

  async leave(ctx: ExtensionContext): Promise<void> {
    await this.current(ctx).groups.leave();
  }

  setAcceptsRequests(ctx: ExtensionContext, value: boolean): void {
    this.current(ctx).groups.setAcceptsRequests(value);
  }

  async snapshot(signal?: AbortSignal): Promise<FleetSnapshot> {
    return this.current().groups.snapshot(signal);
  }

  async send(ctx: ExtensionContext, options: SendOptions, signal?: AbortSignal) {
    const { messages, groups } = this.current(ctx);
    return messages.send(groups, options, signal);
  }

  async wait(ctx: ExtensionContext, sessionId: string, timeoutMs?: number, signal?: AbortSignal): Promise<void> {
    const { messages, groups } = this.current(ctx);
    await messages.wait(groups.active, sessionId, timeoutMs, signal);
  }

  async kill(ctx: ExtensionContext, sessionId: string, signal?: AbortSignal): Promise<void> {
    await this.current(ctx).groups.kill(sessionId, signal);
  }

  async spawn(ctx: ExtensionContext, input: SpawnSessionInput, signal?: AbortSignal): Promise<SpawnSessionResult> {
    return this.current(ctx).launch.spawn(piHost(this.pi, ctx), input, signal);
  }
}
