import { type FleetDebugFields, recordedAckCode } from "../diagnostics/log-fields.js";
import type { GroupMembership, Membership } from "../groups/membership.js";
import type { MessagingService } from "../messages/delivery.js";
import { MAX_MESSAGE_BYTES } from "../peers/protocol/index.js";
import type { FleetHost } from "../pi/host-types.js";
import { normalizeOptionalText, safeError, safeTerminalLine } from "../safe-text.js";
import type { SessionDependencies } from "../sessions/dependencies.js";
import { abortError, type SessionScope, staleError, throwIfAborted } from "../sessions/session-scope.js";
import {
  isTerminalLaunchError,
  normalizeTerminal,
  resolveTerminalPreference,
  terminalDefinition,
} from "../terminals/registry.js";
import { type FleetChildControl, launchEnvelopeEnvironment } from "./envelope.js";
import type { LaunchServices, PiLauncher, SpawnSessionInput, SpawnSessionResult } from "./launch-types.js";
import { ReadinessTimeout, waitForChild } from "./readiness.js";

type Submission =
  | { phase: "preparing" }
  | { phase: "submitting"; control: FleetChildControl }
  | { phase: "waiting"; control: FleetChildControl; terminalId: string }
  | { phase: "joined"; terminalId: string };

export class LaunchOperation {
  constructor(
    private readonly scope: SessionScope,
    private readonly groups: GroupMembership,
    private readonly messages: MessagingService,
    private readonly deps: Pick<SessionDependencies, "now" | "sleep" | "environment" | "randomId">,
    private readonly services: LaunchServices,
  ) {}

  spawn(host: FleetHost, input: SpawnSessionInput, signal?: AbortSignal) {
    return this.scope.track(
      this.scope.observe("spawn", signal, (trace) => this.execute(host, input, trace, this.scope.operation(signal))),
    );
  }

  private async prepare(host: FleetHost, input: SpawnSessionInput, trace: FleetDebugFields, signal: AbortSignal) {
    const { scope, deps, services } = this;
    trace.phase = "terminal_resolution";
    scope.assertCurrent(host.owner);
    if (!host.interactive) throw new Error("fleet_new is supported only in TUI or RPC mode");
    const settings = await services.settings();
    scope.assertCurrent();
    const terminal =
      input.terminal !== undefined
        ? normalizeTerminal(input.terminal)
        : resolveTerminalPreference(settings.defaultTerminal, deps.environment);
    trace.terminal = terminal;
    const definition = terminalDefinition(terminal);
    const { label, mode } = definition;
    const detached = mode === "detached";
    if (detached && input.direction !== undefined) {
      throw new Error(`${label} sessions do not support a split direction`);
    }
    const target = detached ? `detached ${label} session` : `${label} split`;
    trace.phase = "cwd_validation";
    const cwd = await services.resolveCwd(host.cwd, input.cwd);
    scope.assertCurrent();
    const task = normalizeOptionalText(input.task, "task", MAX_MESSAGE_BYTES);
    const launchId = deps.randomId("launch");
    const kickoffCapability = deps.randomId("kickoff");
    const name = normalizeOptionalText(input.name, "name", 200) ?? `Fleet ${launchId.slice(-6)}`;
    throwIfAborted(signal, "Pi Fleet launch aborted");
    trace.phase = "preflight";
    const runtime = await services.loadRuntime();
    scope.assertCurrent();
    throwIfAborted(signal, "Pi Fleet launch aborted");
    const adapter = runtime.createTerminal(terminal);
    await adapter.assertAvailable(signal);
    scope.assertCurrent();
    trace.phase = "confirmation";
    if (settings.confirmSessionLaunch) {
      const prompt = detached ? `Detached ${label} session` : `${target}: ${input.direction ?? "right"}`;
      const confirmed = await host.confirmLaunch(prompt, name, cwd, signal);
      scope.assertCurrent();
      if (!confirmed) throw abortError(`Pi Fleet launch cancelled before creating a ${detached ? target : "split"}`);
    }
    return {
      definition,
      target,
      cwd,
      task,
      launchId,
      kickoffCapability,
      name,
      runtime,
      adapter,
      timeoutMs: settings.launchTimeoutMs,
    };
  }

  private async execute(
    host: FleetHost,
    input: SpawnSessionInput,
    trace: FleetDebugFields,
    signal: AbortSignal,
  ): Promise<SpawnSessionResult> {
    const { scope, groups, deps, services } = this;
    const { definition, target, cwd, task, launchId, kickoffCapability, name, runtime, adapter, timeoutMs } =
      await this.prepare(host, input, trace, signal);
    scope.assertCurrent();
    throwIfAborted(signal, "Pi Fleet launch aborted");
    const { id: terminal, mode, label, embedEnvironment } = definition;
    const detached = mode === "detached";
    const claim = {};
    let membership: Membership | undefined;
    let launcher: PiLauncher | undefined;
    let submission: Submission = { phase: "preparing" };
    host.status(`fleet: launching ${target}`);
    try {
      trace.phase = "membership";
      membership = await groups.claim(host, signal, claim);
      scope.assertCurrent();
      throwIfAborted(signal, "Pi Fleet launch aborted");
      trace.phase = "launcher";
      const directory = membership.transport.endpointManifest?.directory;
      if (!directory) throw new Error("Pi Fleet runtime directory is unavailable");
      const invocation = runtime.resolveInvocation(["--name", name]);
      const control = { launchId, shutdownKey: services.newShutdownKey() };
      const environment = launchEnvelopeEnvironment({
        ...control,
        invite: membership.invite,
        parentSessionId: host.sessionId,
        kickoffCapability,
        childName: name,
        acceptsRequests: false,
        model: host.model,
      });
      launcher = await runtime.createLauncher(
        invocation,
        directory,
        embedEnvironment ? environment : undefined,
        detached ? cwd : undefined,
      );
      if (!membership.isActive()) throw staleError();
      throwIfAborted(signal, "Pi Fleet launch aborted");
      trace.phase = mode;
      submission = { phase: "submitting", control };
      const options = {
        cwd,
        launcherCommand: launcher.command,
        environment: embedEnvironment ? {} : environment,
        signal,
        isCurrent: membership.isActive,
      };
      const { terminalId, version } =
        "spawnDetached" in adapter
          ? await adapter.spawnDetached(options)
          : await adapter.spawnSplit({ ...options, direction: input.direction ?? "right" });
      submission = { phase: "waiting", control, terminalId };
      host.status("fleet: waiting for child session");
      trace.phase = "readiness";
      const child = await waitForChild(membership, launchId, signal, timeoutMs, deps);
      membership.children.ready(child.sessionId, control);
      submission = { phase: "joined", terminalId };
      if (task) {
        trace.phase = "kickoff";
        const { acknowledgement } = await this.messages.deliver(
          membership,
          {
            targetSessionId: child.sessionId,
            mode: "kickoff",
            text: task,
            launchId,
            kickoffCapability,
          },
          signal,
        );
        if (!acknowledgement.accepted) {
          const reason = recordedAckCode(acknowledgement.code);
          if (reason) trace.reason = reason;
          throw runtime.createTerminalLaunchError(
            terminal,
            `${label} created the ${detached ? "session" : "split"}, but the child rejected its first task: ${safeTerminalLine(acknowledgement.error ?? "unknown reason")}`,
            true,
            terminalId,
          );
        }
      }
      trace.phase = "ready";
      return {
        sessionId: child.sessionId,
        ...(child.name ? { name: child.name } : {}),
        cwd: child.cwd,
        terminal,
        terminalId,
        terminalVersion: version,
        ...definition.versionFields?.(version),
        kickoffAccepted: !!task,
      };
    } catch (error) {
      const terminalError = isTerminalLaunchError(error);
      const partial =
        submission.phase === "waiting" || submission.phase === "joined" || (terminalError && error.splitCreated);
      if (error instanceof ReadinessTimeout) trace.reason = "readiness_timeout";
      if (partial) {
        trace.outcome = "partial";
        if ("control" in submission) membership?.children.pending(submission.control);
        if (!terminalError) {
          throw runtime.createTerminalLaunchError(
            terminal,
            detached
              ? `${label} launch interrupted during ${trace.phase}: ${safeError(error)}`
              : `${label} created the split, but the child session did not become ready: ${safeError(error)}`,
            true,
            "terminalId" in submission ? submission.terminalId : undefined,
          );
        }
      } else if (membership) {
        await groups.rollback(claim);
      }
      throw error;
    } finally {
      groups.commit(claim);
      try {
        await launcher?.cleanup();
      } catch (error) {
        if (!scope.signal.aborted) {
          host.notify(`Pi Fleet could not remove its temporary launcher: ${safeError(error)}`, "warning");
        }
      }
      host.status();
    }
  }
}
