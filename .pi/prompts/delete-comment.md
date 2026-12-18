---
description: Review every source comment in scope and remove redundant or stale comments
argument-hint: "[source path]"
---
# Delete comments

Scope: ${@:-packages/*/src/}

1. Use the comment ratchet in `docs/source-comments.md` to inventory and review every source comment in scope.
   Complete the entire scope in one run, without a file or comment limit.
2. Remove all comments verified to be redundant or stale.
   Keep notices, directives, and public API text until a replacement is verified.
   Before deleting an explanation, record workaround context in an issue and decision rationale in an ADR.
   If uncertain, keep the comment and explain why.
3. Prune the baseline, review the diff for parsing or behavior changes, and run the repository checks and tests.
4. Report the counts reviewed, removed, and retained, the reasons for retaining comments, and the verification results.
   If blocked, identify any unreviewed files.
