# 💬 Pi Chat — Talk to Peers Without Leaving Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-chat)](https://www.npmjs.com/package/@narumitw/pi-chat) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Join ephemeral peer-to-peer chat rooms without leaving Pi.
Pi Chat is not an anonymous or reliable messaging service.

## ✨ Features

- Join a public room by name or share a private room by invite.
- Check a peer's fingerprint even if their nickname changes.
- Chat in a separate composer that keeps messages out of Pi's transcript and model context.

## 📦 Install

Install persistently:

```bash
pi install npm:@narumitw/pi-chat
```

Run once from npm:

```bash
pi -e npm:@narumitw/pi-chat
```

Build and run a local checkout:

```bash
npm --workspace @narumitw/pi-chat run build
pi --no-extensions --no-skills --no-session -e ./packages/pi-chat
```

Load the package only once in each Pi process.

Pi extensions execute with your user permissions.
Review source before installing third-party packages.

## 🚀 Quick start

Run `/chat` in Pi's TUI, choose a public or private room, confirm a nickname, and start chatting.
Press `Enter` to send, use Pi's configured newline key for a line break, and scroll with `PageUp` and `PageDown`.

Press `Escape` or `Ctrl+C` to return to the Pi editor without leaving the room or losing your draft.
Use `/chat` to reopen the composer. For a remembered room, Pi Chat reconnects on startup and returns to the last editor you chose.

## 🧭 Rooms and composer

Read [Security and privacy](#-security-and-privacy) before sharing messages or invites.

- **Public:** Browse rooms with `/chat` or enter `/chat #pi-dev` directly. Confirming the public-room warning also remembers the room.
- **Private:** Choose **Create private room** or paste an invite with `/chat <invite>`. **Join and remember** saves the bearer invite in `pi-chat.json`. Choose **Join once** to keep it out of the file.

If no direct neighbor is available, wait for a connection and resend the retained draft.
The relay count is not a delivery receipt. There is no offline retry, exactly-once delivery, or global ordering.

In fullscreen TUI mode, click the **Chat** widget to collapse or expand it without moving keyboard focus.
To restore it with the keyboard, use `/chat` → **Settings** → **Joined room display** and select a visible mode.

## 🪪 Identity and nicknames

In a label such as `Mika~7K2P-9D4M-HQ3T`, compare the fingerprint after `~`, not the nickname.
The short tag is never an authorization boundary.

A fingerprint establishes continuity for one pseudonymous key.
It does **not** prove a person's real-world identity, prevent a user from creating many identities, or recover trust after the local identity is reset or lost.

Pi Chat does not use your OS username, Git identity, repository, or Pi session to choose your nickname.

## ⚙️ Settings

Keep the user settings file (normally `~/.pi/agent/pi-chat.json`) private and out of your project. It contains your secret identity seed and any remembered private invite.
Transcripts, drafts, peers, and unread counts are never stored.

Use **Joined room display** to control message previews. Older settings without `widgetMode` stay status-only so an upgrade does not expose message text.
An older file without `resume` stays disconnected until you remember a room.
The room catalog allows for future multi-room support, but you can connect to only one room at a time.

Existing `pichat:v1` invites still work. Pi Chat migrates saved v1 room IDs to v2 on the next explicit resume save, not when loading the file.
Protocol-v1 clients cannot join the v2 network.

**Reset identity** changes your fingerprint everywhere, forgets startup restore, and leaves the active room.

## 🌐 Network and protocol behavior

Public-room browsing uses a separate pseudonym per room to avoid linking your chat identity across directory listings.
The directory can be empty, stale, or incomplete: HyperDHT cannot enumerate every unknown topic.
Treat participant counts as estimates. Network partitions, churn, clock differences, and multiple identities per user can distort them.

Hyperswarm's default DHT depends on public bootstrap infrastructure. “P2P” does not mean infrastructure-free.
NAT, UDP blocking, enterprise firewalls, bootstrap availability, peer churn, or a partitioned sparse overlay can prevent connectivity or delivery.

## 🔒 Security and privacy

- Noise encrypts direct transport, but DHT infrastructure and direct peers may observe IP addresses, timing, and topic participation metadata.
  Pi Chat does not provide anonymity.
- Anyone holding a private invite can join.
  There is no member revocation in the initial protocol.
  Create a new room after an invite leak.
- Public slugs are guessable.
  Anyone may join, record, or repost public-room content.
- Muting hides one identity locally. It does not stop someone from using other identities.
  Muted messages still travel through your client so your preference does not partition the room.
- Remote peers can save or copy messages.
  Leaving or clearing the local transcript cannot withdraw copies from their devices.
- Pi Chat does not share your workspace, Pi sessions, prompts, or agent output unless you type that information into chat.
- Deleting `pi-chat.json` loses identity continuity and produces a new fingerprint on the next confirmed join.

### Recovery

If startup restore fails, use `/chat` to retry, join another room, or forget the remembered room.
Fix invalid settings manually before saving again.

Use **Leave and forget room** to stop automatic reconnection. If saving fails, you are still connected and the room is still remembered.

## 🧪 Local network smoke

To exercise real local DHT peers instead of mocked transports, run this from a local checkout:

```bash
npm run smoke:chat-network
```

This smoke is intentionally excluded from `npm test` and CI because local UDP scheduling can be nondeterministic under parallel load.

## 🔎 Keywords

Pi extension, Pi coding agent, peer-to-peer chat, P2P developer chat, Hyperswarm, HyperDHT, terminal chat, TypeScript Pi package.

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
