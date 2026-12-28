# ADR: Separate Starship display text from lookup keys

## Status

Accepted.

## Context

Status keys, provider IDs and repository names may contain characters that are
significant to a formatter. Rewriting an entire snapshot before rendering can
change alias selection. Waiting until after truncation to strip terminal controls
can change the visible text.

## Decision

Keep raw keys for exact lookups. Sanitize presentation copies before text
transformations and let the formatter sanitize pass-through values. This avoids
copying the entire snapshot. Transport Jujutsu bookmark names and remotes as
separate fields: quotes, @ and a trailing * can be literal name characters.

Keep the existing lowercase palette lookup before interpreting a Pi color
reference. Palette entries are direct colors, not aliases. Omit unresolved
theme colors so plain inspection and width measurement need no active theme.

Use bounded RE2 patterns instead of backtracking expressions. Group alternation
inside the anchors so a Kubernetes replacement matches a whole label. Discard a
failed directory substitution sequence. If a replacement crosses the repository
style boundary, use the normal format rather than guess a split and lose text.
Status templates share the formatter but receive only their own variables.

## Consequences

The [configuration grammar](../../packages/pi-starship/skills/configure-pi-starship/references/configuration.md)
and [module reference](../../packages/pi-starship/skills/configure-pi-starship/references/modules.md)
define surface behavior. Some inputs deliberately differ from upstream:
zero represents unlimited branch length in the bounded TOML schema, and legacy
top-level direnv booleans and 0/1 flags retain their meaning separately from
the nested three-state codes. The [module verification record](../verification/2026-10-23_pi-starship-module-capabilities.md)
documents the compatibility scope.

Pi exports the `ThemeToken` type but no public runtime registry. Validate
role names against a table that TypeScript checks for completeness. This
keeps validation aligned with Pi without reading a theme before startup.
