---
"@narumitw/pi-sync": patch
---

Keep unselected siblings untouched and preserve files selected with a trailing directory slash across Push and Pull. Partial sync keeps conflicts in these directories together. Read existing Git snapshots containing Unicode line or paragraph separators. Pull and rollback now remove the verified on-disk spelling of a selected file and stop if that spelling is ambiguous. When a transfer also changes session storage, Pi Sync checks the original sessions separately from the destination.
