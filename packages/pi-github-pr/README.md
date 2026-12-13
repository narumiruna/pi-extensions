# 🔎 pi-github-pr — See Current Pull Request Status in Pi

[![npm](https://img.shields.io/npm/v/@narumitw/pi-github-pr)](https://www.npmjs.com/package/@narumitw/pi-github-pr) [![Pi extension](https://img.shields.io/badge/Pi-extension-blue)](https://pi.dev) [![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](./LICENSE)

See the current branch's pull request number, checks, review state, and discussion count in Pi's statusline.

## ✨ Features

- Follow the current branch without setting up webhooks or a separate service.
- Check discussion activity at a glance.
- Use GitHub CLI authentication without storing a separate token.

## 📦 Install

Install and authenticate GitHub CLI first:

```bash
brew install gh
gh auth login
# For GitHub Enterprise Server (include the port if your URL uses one):
gh auth login --hostname github.example.com:8443
```

You do not need to set `GH_HOST` manually.

Install the extension persistently:

```bash
pi install npm:@narumitw/pi-github-pr
```

Try the published package without installing it:

```bash
pi -e npm:@narumitw/pi-github-pr
```

Build and load a local checkout from the repository root:

```bash
npm --workspace @narumitw/pi-github-pr run build
pi -e ./packages/pi-github-pr
```

Pi extensions run with your user permissions.
Review extension source before installing it.

## 🚀 Quick start

Authenticate `gh`, then start Pi in a Git worktree whose current branch has a GitHub pull request.
The pull request status appears automatically:

```text
PR #123: checks passing, approved, 7 comments
PR #123: checks failing (2), changes requested, 3 comments
PR #123: checks pending (5), commented, 12 comments
PR #123: no checks, draft, no comments
```

The trailing count combines PR conversation comments and reviews. It excludes inline diff comments and does not count unresolved review threads.

GitHub CLI can include review text in `latestReviews`. The extension parses the response but does not display comment or review text.

If you see `PR gh missing`, install GitHub CLI. For `PR gh auth`, run `gh auth login` for the repository's host.

## 🔎 Keywords

`pi-package`, `pi-extension`, `github`, `pull-request`, `statusline`, `gh`

## 📄 License

MIT.
See [`LICENSE`](./LICENSE).
