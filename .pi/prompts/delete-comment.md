---
description: Remove source comments by default and preserve necessary explanations outside the code
argument-hint: "[source path]"
---
# Delete comments

Scope: ${@:-packages/*/src/}

1. Use the ratchet in `docs/source-comments.md` to inventory every source comment.
   Review the full scope in one run, without a file or comment limit.
   Reassess prior exceptions. The baseline is not a reason to keep a comment.
2. Remove comments by default, including internal JSDoc. Delete stale text and
   anything the code or tests already explain. Do not create records for restatements.
3. Before deleting a non-obvious explanation, preserve what the code and tests
   do not show. Reuse or update existing records first.
   - Do not create issues for normal compatibility handling, defensive checks
     or code that might be simpler after a future dependency upgrade.
   - Track only a concrete problem that still needs a fix. Reuse an existing
     issue first. Group cases by the fix they need, not by comment or file.
     If no issue covers the problem, describe the trigger, impact and how to
     verify the fix. Keep the draft local unless filing is authorized.
   - Search `docs/adr/` for the decision. If an ADR already covers it, cite
     it in the report without editing it. If it lacks relevant rationale,
     constraints or consequences, add only the missing information.
   - Create an ADR only for a distinct, durable architectural decision that
     no existing ADR covers. If it replaces an earlier decision, link to the
     old ADR with `Supersedes` rather than rewriting its history.
   - Do not create ADRs for local implementation details or just to remove
     comments. Verify any required records before removal. Safety, compatibility
     and lifecycle topics are not automatic exceptions.
4. Keep required legal notices, effective tool directives, type annotations and
   public API documentation without a verified equivalent. Check actual package
   exports and documentation consumers; an internal export alone is not public API.
   If removal could lose a requirement or change behavior, keep the comment and
   identify the specific risk and missing evidence.
5. Do not change executable code. Prune the baseline, compare parsing before
   and after, review the diff, and run the ratchet, repository checks and tests.
6. Report reviewed, removed and retained counts, comment-only lines saved,
   issue and ADR references, and verification results. Justify each retention
   with a file and line; group identical reasons. List any unreviewed files.
