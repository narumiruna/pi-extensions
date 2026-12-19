import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Theme } from "@earendil-works/pi-coding-agent";
import { type TUI, visibleWidth } from "@earendil-works/pi-tui";
import { test } from "vitest";
import { repositoryChannel } from "../src/channels/repository.js";
import { ChannelSession } from "../src/channels/session.js";
import { ChannelView } from "../src/channels/view.js";
import { type FleetPeerDescription, PREVIEW_BYTES, validateMessage, validatePeerDescription } from "../src/protocol.js";

const repo = "shop~0123456789abcdef";
const other = "web~abcdef0123456789";
const peer: FleetPeerDescription = {
  protocolVersion: 2,
  sessionId: "nova",
  name: "Nova",
  pid: 123,
  cwd: "/repo",
  acceptsRequests: true,
  endpointId: "a".repeat(24),
  channels: { repo: other, joined: ["general", other], recent: [] },
};

function fixture(peers = [peer]) {
  const deliveries: string[] = [];
  let counter = 0;
  const session = new ChannelSession({ ...peer, sessionId: "echo", name: "Echo" }, repo, {
    discover: async () => ({ peers, partial: false }),
    createPost: (channel, text) => ({ channel, text, id: `p${++counter}`, issuedAt: Date.now() }),
    deliver: async (target) => {
      deliveries.push(target);
      return true;
    },
  });
  return { session, deliveries };
}

test("Git common directories unify linked worktrees without merging unrelated repositories", async () => {
  const base = await mkdtemp(join(tmpdir(), "fleet-repo-"));
  try {
    assert.equal(await repositoryChannel(base), undefined);
    const root = join(base, "shop");
    const copy = join(base, "second", "shop");
    for (const path of [root, copy]) execFileSync("git", ["init", "-q", path]);
    const id = await repositoryChannel(root);
    assert.match(id ?? "", /^shop~[0-9a-f]{16}$/u);
    assert.notEqual(await repositoryChannel(copy), id);
    const linked = join(base, "linked");
    const admin = join(root, ".git", "worktrees", "linked");
    await mkdir(admin, { recursive: true });
    await mkdir(linked);
    await writeFile(join(admin, "commondir"), "../..\n");
    await writeFile(join(admin, "HEAD"), "ref: refs/heads/linked\n");
    await writeFile(join(linked, ".git"), `gitdir: ${admin}\n`);
    assert.equal(await repositoryChannel(linked), id);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("channel ids disambiguate equal names; subscription changes never expose DMs or auto-join unknown channels", async () => {
  const duplicate = "shop~abcdef0123456789";
  const { session } = fixture([{ ...peer, channels: { repo: duplicate, joined: [duplicate], recent: [] } }]);
  await session.refresh();
  assert.throws(() => session.resolve("#shop"), /ambiguous/u);
  assert.equal(session.resolve(`#${duplicate}`), duplicate);
  assert.throws(() => session.subscribe("arbitrary", true), /Unknown/u);
  assert.deepEqual(session.joined, ["general", repo]);
  session.subscribe(duplicate, true);
  assert.equal(session.list().find((c) => c.id === duplicate)?.members, 2);
  await session.post("general", "small");
  await session.post(repo, "x".repeat(PREVIEW_BYTES));
  assert.deepEqual(
    session.describe().recent.map((p) => p.text),
    ["small"],
  );
  assert.ok(Buffer.byteLength(JSON.stringify(session.describe().recent)) <= PREVIEW_BYTES);
  await assert.rejects(session.post(repo, " "), /Invalid/u);
  await assert.rejects(session.post(repo, "界".repeat(6000)), /oversized/u);
  session.close();
  await assert.rejects(session.refresh(), /aborted/u);
});

test("channel metadata is bounded and channel messages cannot start turns", () => {
  const message = {
    id: "msg",
    fromSessionId: "a",
    toSessionId: "b",
    issuedAt: 100,
    expiresAt: 200,
    text: "test",
    channel: "general",
    mode: "notify",
  };
  assert.deepEqual(validateMessage(message), message);
  for (const patch of [
    { mode: "request" },
    { mode: "kickoff", launchId: "abc" },
    { mode: "reply", replyTo: "other" },
    { channel: "@nova" },
    { channel: "arbitrary" },
  ]) {
    assert.throws(() => validateMessage({ ...message, ...patch }), /channel/iu);
  }
  assert.deepEqual(validatePeerDescription(peer), peer);
  for (const patch of [
    { joined: Array(65).fill("general") },
    { repo: "general" },
    { joined: ["bad"] },
    { recent: [{ ...message }] },
    { recent: [{ id: "abc", text: "x".repeat(PREVIEW_BYTES), issuedAt: 10, channel: repo }] },
  ]) {
    assert.throws(() => validatePeerDescription({ ...peer, channels: { ...peer.channels, ...patch } }));
  }
});

test("the two-pane view previews, joins, posts, leaves, and sends DMs without crossing drafts", async () => {
  const { session, deliveries } = fixture();
  await session.refresh();
  const dm: string[] = [];
  let closed = 0;
  const terminal = { rows: 30 };
  let borderCalls = 0;
  const view = new ChannelView(
    { terminal, requestRender: () => {} } as unknown as TUI,
    {
      fg: (role: string, text: string) => {
        if (role === "border") borderCalls++;
        return text;
      },
      bold: (text: string) => text,
    } as Theme,
    session,
    async (id, text) => {
      dm.push(`${id}:${text}`);
    },
    new AbortController().signal,
    () => {
      closed++;
    },
  );
  view.focused = true;
  const screen = () => view.render(92).join("\n");
  const enter = () => view.handleInput("\r");
  const down = () => view.handleInput("\x1b[B");
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(view.render(0), []);
  const full = view.render(92);
  assert.ok(borderCalls > 0);
  assert.equal(visibleWidth(full[0]), 92);
  assert.equal(full[0], full.at(-1));
  terminal.rows = 4;
  view.invalidate();
  assert.match(screen(), /› #shop/u);
  assert.equal(view.render(92).length, 1);
  terminal.rows = 30;
  assert.deepEqual(view.render(92), full);
  assert.match(screen(), /› #shop/u);
  assert.match(screen(), /Public · preview/u);
  assert.match(screen(), /Direct messages/u);
  session.record({
    id: "m1",
    issuedAt: 100,
    expiresAt: 200,
    fromSessionId: "nova",
    fromName: "\x1b[31mSomeone",
    toSessionId: "echo",
    mode: "notify",
    text: "你好\x1b[2J",
  });
  assert.match(screen(), /@Nova \[1 new\]/u);
  down();
  assert.match(screen(), /Enter join/u);
  enter();
  assert.ok(session.accepts(other));
  enter();
  for (const char of "web") view.handleInput(char);
  enter();
  await settle();
  assert.deepEqual(deliveries, ["nova"]);
  assert.match(screen(), /1 accepted/u);
  enter();
  view.handleInput("z");
  view.handleInput("\x1b");
  view.handleInput(" ");
  assert.equal(session.accepts(other), false);
  down();
  assert.match(screen(), /你好/u);
  assert.equal(screen().includes("\x1b[2J"), false);
  assert.equal(session.unreadCounts().size, 0);
  enter();
  view.handleInput("a");
  terminal.rows = 4;
  assert.match(screen(), /a/u);
  terminal.rows = 30;
  for (const width of [1, 8, 32, 61, 62, 85, 130])
    for (const line of view.render(width)) assert.ok(visibleWidth(line) <= width);
  enter();
  await settle();
  assert.deepEqual(dm, ["nova:a"]);
  session.close();
  assert.equal(closed, 1);
  view.dispose();
  assert.equal(closed, 1);
});
