# 🌳 pi-worktree — Create, Switch, and Remove Git Worktrees in Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-worktree)](https://www.npmjs.com/package/@narumitw/pi-worktree) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

Manage Git worktrees through `/worktree` without leaving Pi.

## ✨ Features

- Inspect local worktree status and create a worktree from a new or unoccupied local branch.
- Continue the active conversation in another worktree when possible.
- Review ignored files and recovery risks before removing a worktree or pruning stale metadata.

## 📦 Install

This extension runs Git and writes settings and Pi sessions with Pi's process permissions.
Install it only from a source you trust.

```bash
pi install npm:@narumitw/pi-worktree
```

Try without installing permanently:

```bash
pi -e npm:@narumitw/pi-worktree
```

Try this package locally from the repository root:

```bash
npm --workspace @narumitw/pi-worktree run build
pi -e ./packages/pi-worktree
```

## 🚀 Quick start

Run `/worktree` in TUI or RPC mode and choose an action.
Git must be installed and Pi must be inside a non-bare worktree.

See [Add defaults](#-add-defaults) for creation rules and [Pi workspace switching](#-pi-workspace-switching) for conversation transfer and failure recovery.
Before confirming removal or pruning, review [Safety boundaries](#safety-boundaries). You can lose ignored files and recovery pointers even though branches are not deleted.

## 🌿 Add defaults

When creating a branch from detached HEAD, enter an explicit commit-ish.
Check the commit ID in the preview. A new branch starts at that commit even if the source ref moves.
Git has no atomic compare-and-add operation for an existing branch. If its HEAD differs after creation, inspect the retained worktree rather than assuming the operation rolled back.

The suggested path uses the main worktree's directory name, even when you run Add from a linked worktree:

```text
main worktree: /home/user/workspace/project
branch:        feat/login
root:          /home/user/.worktrees
suggested:     /home/user/.worktrees/project/feat-login
```

Leave the path input blank to accept the suggestion. If two branches map to the same path, choose a different, unused path.
Relative paths start from Pi's current working directory.

## ⚙️ Settings

Use **Configure worktree root** or edit the user settings file (normally `~/.pi/agent/pi-worktree.json`):

```json
{
  "worktreeRoot": "~/worktrees"
}
```

Use a home-prefixed or absolute path, not shell variables.
Submit a blank value in **Configure worktree root** to remove the override. Changing the root does not move existing worktrees.
Fix an invalid settings file manually before trying to configure the root again.

## 🔀 Pi workspace switching

A child shell's `cd` cannot change Pi's working directory, so switching prepares a Pi session in the target worktree.
Wait for Pi to finish the current turn so the conversation is saved. If you used `/tree`, the selected branch follows you, not a newer inactive branch.
Even with `--no-session`, switching writes the active conversation to Pi's session storage for the target worktree.
Pi controls project trust and which extensions and resources load in the new workspace.

If switching fails after Add, the extension retains the successfully created Git worktree.
If Pi prepared a target session before the failure, it retains that session too.
Resolve the reported Pi or session issue, then run `/worktree` and choose **Switch worktree**.

<a id="safety-boundaries"></a>

## 🛡️ Safety boundaries

- Before removal, save local changes, untracked files, and initialized submodule data. Clear intentional `assume-unchanged` and `skip-worktree` flags. Sparse-checkout entries outside the active rules are exempt when Git can verify them.
- **Ignored files and directories do not block removal.** Back up anything you need from the confirmation list before approving deletion.
- Before removal or pruning, make sure a detached HEAD is reachable from a local branch, tag, or remote ref.
- A commit listed in the recovery warning may survive only through the worktree's administrative history. Approval removes those recovery pointers, so Git may later garbage-collect the commit. Create a branch or tag first if you need it.

Status is a local snapshot, not a remote refresh. A missing upstream means **not configured**, not proof that no commits are unpushed.
Snapshots can become stale immediately and never replace the stricter Remove and Prune checks.

Use Git directly for force removal, branch deletion, custom prune expiry, detach or orphan creation, move, repair, lock, unlock, and remote refresh operations.

## 🔎 Keywords

`pi-package`, `pi-extension`, `git`, `worktree`, `workspace`, `session`

## 📄 License

[MIT](./LICENSE)
