# 🔔 pi-notify

[![npm](https://img.shields.io/npm/v/@narumitw/pi-notify)](https://www.npmjs.com/package/@narumitw/pi-notify)
[![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Send reminders through Telegram, Gotify, Slack, ntfy, Pushover, Discord, Bark, LINE, Microsoft Teams Workflows, or a Generic webhook when Pi stops automatic work.

## ✨ Features

- Send reminders to multiple destinations.
- Identify the computer, session, repository, branch, and worktree without forwarding conversations.
- Choose immediate notifications or reminders after terminal inactivity.
- Configure and test destinations through a masked, menu-first setup flow.

## 📦 Install

Extensions run with Pi's permissions. Enable this extension only if the notification metadata may leave your computer. Notification tokens, device keys, LINE recipient IDs, and complete Slack, Discord, Teams, and Generic webhook URLs are private values stored in a private User settings file, not Project settings.

From a local checkout, run these commands from the repository root:

```sh
npm install
npm --workspace @narumitw/pi-notify run build
pi -e ./packages/pi-notify
```

Install from npm or try it for one session:

```sh
pi install npm:@narumitw/pi-notify
pi -e npm:@narumitw/pi-notify
```

Restart Pi or run `/reload` after persistent installation. Use a Pi version with `agent_settled`, `getAgentDir()`, and trusted project settings, plus Node.js with native `fetch` and `AbortSignal.any()`.

## 🚀 Quick start

1. Subscribe to a topic in your ntfy client. A topic name is not access control: configure [server authentication and topic permissions](https://docs.ntfy.sh/config/#access-control) before sending private metadata. Public topics can expose messages and permit unwanted publishers.
2. Run `/notify` in TUI mode and add an ntfy destination. Enter the topic, review the server URL, and enter any access token in the masked input.
3. Choose Save and use to save and select the destination for User notifications, or Save only to store it without selecting it. Use Send test to preview the metadata and confirm one external request.

Expect automatic reminders after **Save and use** unless you turned notifications off or a Project selection overrides your choice. See [provider setup and revocation](./docs/settings.md#provider-setup-and-revocation) for other destinations.

For Slack, create a [Slack app](https://api.slack.com/apps), enable Incoming Webhooks, and choose Add New Webhook to Workspace. Authorize the channel that must receive notifications and copy its webhook URL. Enter it only in the masked setup input or User settings, never in Pi chat. The installation fixes the channel; a destination cannot override it. See [Slack setup and revocation](./docs/settings.md#slack-setup-and-revocation).

For Microsoft Teams, create a Workflows flow with **When a Teams webhook request is received**, select **Anyone** authentication, and configure its downstream chat/channel action. Paste the current generated URL only into the masked input or User settings. The integration has not been verified live; HTTP 202 means trigger acceptance, not a successful Teams post. Check workflow run history and the receiving chat/channel after a confirmed test. See [Teams setup and revocation](./docs/settings.md#teams-setup-and-revocation).

For LINE, enable Messaging API on a LINE Official Account and obtain a channel access token and eligible user, group, or room ID. `/notify` accepts both in masked inputs. Delivery consumes the account's applicable message allowance; quotas and plans vary by region. LINE Notify is not supported. See [LINE setup and revocation](./docs/settings.md#line-setup-and-revocation).

## ⚙️ Settings

User settings are stored at `<getAgentDir()>/pi-notify.json`, normally `~/.pi/agent/pi-notify.json`. Trusted project overrides use `<workspace>/.pi/pi-notify.json`. Choose User or Project scope in `/notify` Settings. Destinations and credentials are always User-scoped.

Settings changes save immediately; closing the menu does not undo them. Confirm destination edits to save them. After manual file edits, run `/reload`.

```json
{
  "enabled": true,
  "mode": "after-inactivity",
  "inactivitySeconds": 30,
  "targetIds": ["personal"],
  "destinations": {
    "personal": {
      "provider": "ntfy",
      "label": "Personal ntfy",
      "serverUrl": "https://ntfy.sh",
      "topic": "replace-with-your-topic",
      "accessToken": "<access-token>",
      "priority": 3
    }
  }
}
```

See the bundled [settings and behavior reference](./docs/settings.md) for accepted values, inheritance, persistence, provider boundaries, failure recovery, and inactivity timing.

## 🔒 Security and privacy

Notifications send the Pi host's name, session name and ID, working directory, available Git repository/worktree/branch, elapsed time, and settlement timestamp, not conversation content. Names and paths can disclose private information. Over SSH, they describe the remote host.

The Gotify application owner and people with access to the selected channel, chat, group, or room can read the metadata. Slack desktop notifications can also show it. LINE and Teams clients may turn text into links. Cancelling a test cannot recall a message already accepted by the provider.

JavaScript memory is not secure credential storage. Removing a destination does not revoke its credential. Revoke exposed credentials with the provider before replacing them in User settings. See [provider revocation instructions](./docs/settings.md#provider-setup-and-revocation).

Use HTTPS for Gotify, ntfy, Bark, and Generic webhooks. HTTP sends credentials and metadata without encryption. User-configured endpoints can reach private addresses on the Pi host's network. Trust the server before sending metadata: ntfy access tokens have the user's full access, and the Bark server can log request bodies.

## 🚧 Limitations

Use a commercial Slack Incoming Webhook, a Gotify application token (not a client token), or a Discord webhook for a normal text channel. Allow for server and proxy limits. See [provider fields and limits](./docs/settings.md#new-provider-fields) and the [payload and delivery reference](./docs/settings.md#work-periods-and-delivery).

For [Teams](./docs/settings.md#microsoft-teams), use commercial Workflows, not legacy Office connectors. Workflow ownership, account permissions, tenant policy, and Workflows availability affect delivery. For [LINE](./docs/settings.md#line), HTTP acceptance does not prove receipt, for example if the recipient blocked the account.

Inactivity means no input reached this extension, not proof that you are away. Pi can consume fullscreen focus, mouse, scrolling, and search events before the extension sees them. Reading without typing can still produce a reminder. Type a key that reaches the editor to cancel a pending reminder. RPC, print, and JSON cannot observe terminal input, so inactivity mode delivers at settlement instead.

Settlement means Pi will not continue automatically, not that the task succeeded. Do not expect reminders for manual aborts, interactive confirmation prompts, or preflight errors without a settled work period.

Delivery is best effort. Rate limits can reject rapid runs, and immediate shutdown can cancel delivery, especially in short-lived headless sessions. Check Status for errors before trying again. Provider acceptance does not mean someone read the message.

Before downgrading, remove unsupported destination IDs from every explicit Project selection and from User selections, then delete those destinations while the current version is installed. Older versions disable automatic delivery even for unselected unsupported destinations. Revoke unused credentials separately. See [rollback steps](./docs/settings.md#persistence-and-recovery).

## 🔎 Keywords

Pi coding agent, Telegram bot, Gotify, Slack Incoming Webhooks, ntfy, Pushover, Discord webhook, Bark, LINE Messaging API, Microsoft Teams Workflows, Generic webhook, self-hosted notifications, completion notification, inactivity reminder, Git worktree.

## 📄 License

[MIT](./LICENSE).
