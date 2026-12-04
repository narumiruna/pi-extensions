---
description: Review and remove source comments in a bounded batch
argument-hint: "[source path]"
---
# Delete comments

Scope: ${@:-packages/*/src/}

Use the comment ratchet in `docs/source-comments.md` to inventory and prune a bounded batch. Delete only verified redundant or stale comments. Keep notices, directives, and public API text until a replacement is verified. Preserve workaround context in an issue and decision rationale in an ADR before removing it. Review the diff for parsing or behavior changes, run the repository checks and tests, and report the counts and unresolved comments.
