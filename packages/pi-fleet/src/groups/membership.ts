import type { FleetLaunchAuthorization } from "../children/envelope.js";
import { ChildRegistry, type ChildState } from "../children/registry.js";
import type { FleetDiscoveryIssue, FleetTransportPort } from "../peers/connection-types.js";
import {
  createGroup,
  FLEET_PROTOCOL_VERSION,
  type FleetGroup,
  type FleetMessage,
  type FleetPeerDescription,
  formatInvite,
  parseInvite,
} from "../peers/protocol/index.js";
import type { FleetHost } from "../pi/host-types.js";
import type { SessionDependencies } from "../sessions/dependencies.js";
import { type SessionScope, staleError } from "../sessions/session-scope.js";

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

interface Inbox {
  receive(host: FleetHost, message: FleetMessage): void;
  isIdle(host: FleetHost): boolean;
}

interface GroupState {
  readonly invite: string;
  acceptsRequests: boolean;
  launch?: FleetLaunchAuthorization;
  kickoffConsumed: boolean;
}

export interface Membership {
  readonly invite: string;
  readonly transport: FleetTransportPort;
  readonly children: ChildRegistry;
  isActive(): boolean;
}

interface ConnectedGroup extends Membership, GroupState {
  group: FleetGroup;
}

export class GroupMembership {
  private current?: ConnectedGroup;
  private rollbackOwner?: object;
  private membershipMutation: Promise<void> = Promise.resolve();

  constructor(
    private readonly scope: SessionScope,
    private readonly deps: Pick<SessionDependencies, "createTransport" | "now" | "runtimeBaseDirectory">,
    private readonly inbox: Inbox,
  ) {}

  get active(): Membership | undefined {
    return this.current;
  }

  get acceptsRequests(): boolean {
    return this.current?.acceptsRequests ?? false;
  }

  handoff(): (GroupState & ChildState) | undefined {
    if (!this.current) return;
    const { invite, acceptsRequests, launch, kickoffConsumed, children } = this.current;
    return { invite, acceptsRequests, launch, kickoffConsumed, ...children.handoff() };
  }

  restore(state: GroupState, children?: ChildState): Promise<Membership> {
    return this.mutateMembership(() =>
      this.connect(this.scope.host, parseInvite(state.invite), state, this.scope.signal, children),
    );
  }

  start(host: FleetHost, acceptsRequests: boolean, signal?: AbortSignal): Promise<FleetSnapshot> {
    return this.mutateMembership(async () => {
      this.scope.assertCurrent(host.owner);
      this.rollbackOwner = undefined;
      if (!this.current) await this.create(host, acceptsRequests, this.scope.operation(signal));
      return this.snapshot(signal);
    });
  }

  join(host: FleetHost, invite: string, acceptsRequests: boolean, signal?: AbortSignal): Promise<FleetSnapshot> {
    return this.mutateMembership(async () => {
      this.scope.assertCurrent(host.owner);
      const group = parseInvite(invite);
      if (this.current) throw new Error("Leave the current Pi Fleet group before joining another");
      await this.connect(
        host,
        group,
        { invite, acceptsRequests, kickoffConsumed: false },
        this.scope.operation(signal),
      );
      return this.snapshot(signal);
    });
  }

  claim(host: FleetHost, signal: AbortSignal, owner: object): Promise<Membership> {
    return this.mutateMembership(async () => {
      this.scope.assertCurrent(host.owner);
      if (this.current) return this.retain();
      const membership = await this.create(host, false, signal);
      this.rollbackOwner = owner;
      return membership;
    });
  }

  retain(): Membership {
    if (!this.current) throw new Error("Pi Fleet is not connected");
    this.rollbackOwner = undefined;
    return this.current;
  }

  commit(owner: object): void {
    if (this.rollbackOwner === owner) this.rollbackOwner = undefined;
  }

  rollback(owner: object): Promise<void> {
    if (this.rollbackOwner !== owner) return Promise.resolve();
    return this.mutateMembership(async () => {
      if (this.rollbackOwner === owner) await this.disconnect();
    });
  }

  setAcceptsRequests(value: boolean): void {
    if (!this.current) throw new Error("Pi Fleet is not connected");
    this.rollbackOwner = undefined;
    this.current.acceptsRequests = value;
    this.current.transport.setAcceptsRequests(value);
  }

  async kill(sessionId: string, signal?: AbortSignal): Promise<void> {
    const membership = this.current;
    const notChild = "fleet_kill can only stop a child launched by this session in the current group";
    if (!membership || sessionId === this.scope.host.sessionId) throw new Error(notChild);
    const { children, transport } = membership;
    const operation = this.scope.operation(signal);
    let child = children.known(sessionId);
    if (!child && children.hasPending) {
      const launchId = await this.scope.track(transport.getLaunchId(sessionId, operation));
      if (operation.aborted || !membership.isActive()) throw staleError();
      if (launchId) child = children.identify(sessionId, launchId);
    }
    if (!child) throw new Error(notChild);
    await this.scope.track(transport.requestShutdown(sessionId, child, operation));
    children.forget(sessionId, child);
  }

  snapshot(signal?: AbortSignal): Promise<FleetSnapshot> {
    return this.scope.observe("peer_list", signal, async (trace) => {
      this.scope.assertCurrent();
      const membership = this.current;
      if (!membership) {
        trace.peerCount = trace.issueCount = 0;
        trace.saturated = false;
        return { connected: false, acceptsRequests: false, peers: [] };
      }
      this.rollbackOwner = undefined;
      const operation = this.scope.operation(signal);
      const { transport } = membership;
      const discovery = transport.discover
        ? await transport.discover(operation)
        : {
            peers: await transport.listPeers(operation),
            issues: [],
            saturated: false,
          };
      if (operation.aborted || !membership.isActive()) throw staleError();
      membership.children.remember(discovery.peers);
      trace.peerCount = discovery.peers.length;
      trace.issueCount = discovery.issues.length;
      trace.saturated = discovery.saturated;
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
    });
  }

  leave(): Promise<void> {
    return this.mutateMembership(() => this.disconnect());
  }

  private async disconnect(): Promise<void> {
    const membership = this.current;
    this.current = undefined;
    this.rollbackOwner = undefined;
    if (!membership) return;
    await this.scope.observe("group_leave", undefined, async () => {
      try {
        await membership.transport.stop();
      } finally {
        membership.group.secret.fill(0);
      }
    });
  }

  private create(host: FleetHost, acceptsRequests: boolean, signal: AbortSignal) {
    const group = createGroup();
    return this.connect(
      host,
      group,
      { invite: formatInvite(group.secret), acceptsRequests, kickoffConsumed: false },
      signal,
    );
  }

  private connect(
    host: FleetHost,
    group: FleetGroup,
    state: GroupState,
    signal: AbortSignal,
    children?: ChildState,
  ): Promise<Membership> {
    return this.scope.observe("group_connect", signal, async () => {
      this.scope.assertCurrent(host.owner);
      if (this.current) {
        if (this.current.group.id === group.id) return this.current;
        throw new Error("Pi Fleet is already connected to another group");
      }
      const { launch, acceptsRequests, invite } = state;
      const launchId = launch?.launchId;
      const recent = host.history();
      let kickoffConsumed = state.kickoffConsumed || !!(launchId && recent.consumedLaunchIds.has(launchId));
      const isActive = (): boolean => !this.scope.signal.aborted && this.current?.transport === transport;
      const transport: FleetTransportPort = this.deps.createTransport({
        group,
        peer: {
          protocolVersion: FLEET_PROTOCOL_VERSION,
          sessionId: host.sessionId,
          ...(host.name ? { name: host.name } : {}),
          cwd: host.cwd,
          pid: host.pid,
          ...(launchId ? { launchId } : {}),
          acceptsRequests,
        },
        ...(this.deps.runtimeBaseDirectory ? { baseDirectory: this.deps.runtimeBaseDirectory } : {}),
        seenMessageIds: recent.messageIds,
        isIdle: () => this.inbox.isIdle(host),
        kickoffCapability: launch?.kickoffCapability,
        kickoffConsumed,
        parent: launch && {
          sessionId: launch.parentSessionId,
          shutdownKey: launch.shutdownKey,
          onShutdown: () => {
            if (!isActive()) return false;
            host.shutdown();
            return true;
          },
        },
        onMessage: async (message, deliverySignal) => {
          if (deliverySignal?.aborted || this.scope.signal.aborted) return;
          this.inbox.receive(host, message);
          if (message.mode === "kickoff") {
            kickoffConsumed = true;
            if (this.current?.transport === transport) this.current.kickoffConsumed = true;
          }
        },
        now: this.deps.now,
      });
      host.status("fleet: joining local group");
      try {
        await this.scope.track(transport.start(signal));
        if (signal.aborted || this.scope.signal.aborted) throw staleError();
        this.current = {
          group,
          invite,
          acceptsRequests,
          launch,
          kickoffConsumed,
          children: new ChildRegistry(children),
          transport,
          isActive,
        };
        return this.current;
      } catch (error) {
        try {
          await transport.stop();
        } finally {
          group.secret.fill(0);
        }
        throw error;
      } finally {
        host.status();
      }
    });
  }

  private mutateMembership<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.membershipMutation.then(operation, operation);
    this.membershipMutation = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
}
