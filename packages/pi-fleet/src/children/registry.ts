import type { FleetPeerDescription } from "../peers/protocol/index.js";
import type { FleetChildControl } from "./envelope.js";

interface PendingChild extends FleetChildControl {
  sessionId?: string;
}

export interface ChildState {
  children: Map<string, FleetChildControl>;
  pendingChildren: Map<string, PendingChild>;
}

export class ChildRegistry {
  private readonly state: ChildState;

  constructor(state?: ChildState) {
    this.state = { children: new Map(state?.children), pendingChildren: new Map(state?.pendingChildren) };
  }

  handoff(): ChildState {
    return this.state;
  }

  ready(sessionId: string, child: FleetChildControl): void {
    this.state.children.set(sessionId, child);
    this.state.pendingChildren.delete(child.launchId);
  }

  pending(child: FleetChildControl): void {
    this.state.pendingChildren.set(child.launchId, child);
  }

  remember(peers: readonly FleetPeerDescription[]): void {
    if (!this.state.pendingChildren.size) return;
    for (const peer of peers) {
      const child = peer.launchId && this.state.pendingChildren.get(peer.launchId);
      if (child) child.sessionId ??= peer.sessionId;
    }
  }

  known(sessionId: string): FleetChildControl | undefined {
    const child = this.state.children.get(sessionId);
    if (child) return child;
    for (const pending of this.state.pendingChildren.values()) {
      if (pending.sessionId === sessionId) return pending;
    }
    return undefined;
  }

  get hasPending(): boolean {
    return this.state.pendingChildren.size > 0;
  }

  identify(sessionId: string, launchId: string): FleetChildControl | undefined {
    const child = this.state.pendingChildren.get(launchId);
    if (!child) return;
    child.sessionId = sessionId;
    return child;
  }

  forget(sessionId: string, child: FleetChildControl): void {
    const { children, pendingChildren } = this.state;
    if (children.get(sessionId) === child) children.delete(sessionId);
    if (pendingChildren.get(child.launchId) === child) pendingChildren.delete(child.launchId);
  }
}
