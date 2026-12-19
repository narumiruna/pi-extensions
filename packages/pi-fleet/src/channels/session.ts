import {
  type ChannelDescription,
  type FleetLocalPeerDescription,
  type FleetMessage,
  type FleetPeerDescription,
  MAX_MESSAGE_BYTES,
  MAX_SUBSCRIPTIONS,
  PREVIEW_BYTES,
  type PublicPost,
} from "../protocol.js";
import { safeTerminalLine } from "../text.js";

export interface ChannelEntry {
  id: string;
  issuedAt: number;
  from: string;
  name: string;
  text: string;
  target: string;
}

interface ChannelPort {
  discover(signal?: AbortSignal): Promise<{ peers: FleetPeerDescription[]; partial: boolean }>;
  deliver(target: string, post: PublicPost, signal?: AbortSignal): Promise<boolean>;
  createPost(channel: string, text: string): PublicPost;
}

export function channelName(id: string): string {
  return `#${id.split("~")[0]}`;
}

export class ChannelSession {
  private readonly subscribed: Set<string>;
  private readonly log: ChannelEntry[] = [];
  private readonly unread = new Set<ChannelEntry>();
  private readonly listeners = new Set<() => void>();
  private readonly lifetime = new AbortController();
  readonly signal = this.lifetime.signal;
  peers: FleetPeerDescription[] = [];
  partial = false;

  constructor(
    readonly self: FleetLocalPeerDescription,
    readonly repo: string | undefined,
    private readonly port: ChannelPort,
    joined?: string[],
  ) {
    this.subscribed = new Set(joined ?? (repo ? ["general", repo] : ["general"]));
  }

  close(): void {
    this.lifetime.abort();
    this.listeners.clear();
  }

  watch(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get joined(): string[] {
    return [...this.subscribed];
  }

  describe(): ChannelDescription {
    const recent: PublicPost[] = [];
    let size = 2;
    for (let i = this.log.length - 1; i >= 0; i--) {
      const entry = this.log[i];
      if (entry.from !== this.self.sessionId || entry.target.startsWith("@")) continue;
      const post = { id: entry.id, issuedAt: entry.issuedAt, channel: entry.target, text: entry.text };
      const bytes = Buffer.byteLength(JSON.stringify(post)) + 1;
      if (size + bytes > PREVIEW_BYTES) continue;
      size += bytes;
      recent.unshift(post);
    }
    return { repo: this.repo, joined: this.joined, recent };
  }

  async refresh(signal?: AbortSignal): Promise<void> {
    const operation = signal ? AbortSignal.any([signal, this.signal]) : this.signal;
    operation.throwIfAborted();
    const result = await this.port.discover(operation);
    operation.throwIfAborted();
    this.peers = result.peers;
    this.partial = result.partial;
  }

  list() {
    const ids = new Set(["general", ...this.subscribed]);
    if (this.repo) ids.add(this.repo);
    for (const { channels } of this.peers) {
      if (channels?.repo) ids.add(channels.repo);
      for (const id of channels?.joined ?? []) ids.add(id);
    }
    const counts = new Map<string, number>();
    for (const peer of this.peers) {
      for (const id of new Set(peer.channels?.joined)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    const labels = new Set<string>();
    const collisions = new Set<string>();
    for (const id of ids) {
      const label = channelName(id);
      if (labels.has(label)) collisions.add(label);
      labels.add(label);
    }
    return [...ids].map((id) => {
      const label = channelName(id);
      const joined = this.subscribed.has(id);
      return {
        id,
        name: id !== "general" && collisions.has(label) ? `#${id}` : label,
        joined,
        members: (counts.get(id) ?? 0) + Number(joined),
      };
    });
  }

  resolve(input: string): string {
    const key = input.replace(/^#/u, "");
    const channel = this.list().find(({ id, name }) => id === key || name === `#${key}`);
    if (!channel) throw new Error("Unknown or ambiguous channel. List channels and use the exact channel id.");
    return channel.id;
  }

  subscribe(id: string, join: boolean): void {
    this.signal.throwIfAborted();
    if (!join) this.subscribed.delete(id);
    else {
      if (!this.subscribed.has(id) && this.subscribed.size >= MAX_SUBSCRIPTIONS)
        throw new Error("Channel subscription limit reached");
      this.subscribed.add(this.resolve(id));
    }
    for (const listener of this.listeners) listener();
  }

  accepts(id: string): boolean {
    return !this.signal.aborted && this.subscribed.has(id);
  }

  record(message: FleetMessage): void {
    if (message.mode === "kickoff" || this.signal.aborted) return;
    const from = message.fromSessionId;
    const target = message.channel ?? `@${from === this.self.sessionId ? message.toSessionId : from}`;
    this.append({
      id: message.id,
      issuedAt: message.issuedAt,
      text: message.text,
      from,
      name: message.fromName ?? from,
      target,
    });
  }

  unreadCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const { target } of this.unread) counts.set(target, (counts.get(target) ?? 0) + 1);
    return counts;
  }

  markRead(target: string): void {
    for (const entry of this.unread) if (entry.target === target) this.unread.delete(entry);
  }

  history(target: string): ChannelEntry[] {
    const entries = this.log.filter((entry) => entry.target === target);
    if (target.startsWith("@")) return entries;
    const seen = new Set(entries.map((entry) => `${entry.from}:${entry.id}`));
    for (const peer of this.peers) {
      for (const post of peer.channels?.recent ?? []) {
        const key = `${peer.sessionId}:${post.id}`;
        if (post.channel !== target || seen.has(key)) continue;
        seen.add(key);
        entries.push({ ...post, target, from: peer.sessionId, name: peer.name ?? peer.sessionId });
      }
    }
    return entries.sort((a, b) => a.issuedAt - b.issuedAt).slice(-100);
  }

  async post(id: string, text: string, signal?: AbortSignal) {
    if (!text.trim() || Buffer.byteLength(text) > MAX_MESSAGE_BYTES)
      throw new Error("Invalid or oversized channel message");
    if (!this.accepts(id)) throw new Error("Join the channel before posting");
    const operation = signal ? AbortSignal.any([signal, this.signal]) : this.signal;
    const post = this.port.createPost(id, text);
    const targets = this.targets(id);
    const failed: string[] = [];
    for (let index = 0; index < targets.length; index += 4) {
      operation.throwIfAborted();
      await Promise.all(
        targets.slice(index, index + 4).map(async (target) => {
          const accepted = await this.port.deliver(target, post, operation).catch(() => false);
          if (!accepted) failed.push(target);
        }),
      );
    }
    operation.throwIfAborted();
    this.append({ ...post, target: id, from: this.self.sessionId, name: this.self.name ?? this.self.sessionId });
    return { accepted: targets.length - failed.length, failed, partial: this.partial };
  }

  private targets(id: string): string[] {
    return this.peers.filter((peer) => peer.channels?.joined.includes(id)).map((peer) => peer.sessionId);
  }

  private append(entry: ChannelEntry): void {
    const item = { ...entry, name: safeTerminalLine(entry.name) };
    this.log.push(item);
    if (item.from !== this.self.sessionId) this.unread.add(item);
    if (this.log.length > 100) {
      const oldest = this.log.shift();
      if (oldest) this.unread.delete(oldest);
    }
    for (const listener of this.listeners) listener();
  }
}
