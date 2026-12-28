# Recheck Kit's paste handling at the Pi input boundary

Pi normally sends a complete bracketed paste. Some hosts can deliver the
full opening marker, text and closing marker in separate calls. The
[Copy handler](../../packages/pi-tui-kit/src/components/document-copy.ts)
tracks this state without retaining the text. Retire that gate only if
host dispatch or a shared guard excludes pasted shortcuts in every
supported mode. Extend the [Copy key tests](../../packages/pi-tui-kit/test/document-copy-keys.test.ts)
to send the Copy key between separately delivered markers and verify
that only the next unpasted key can copy.

The [search adapter](../../packages/pi-tui-kit/src/components/rendering.ts)
also uses bracketed paste to restore text without dispatching printable
bindings. It removes terminal controls first so saved text cannot close
the paste. Replace the synthetic paste only when the supported input APIs
set the query and leave the cursor at its end without firing any binding.
Verify [restoration with remapped keys and embedded paste markers](../../packages/pi-tui-kit/test/search-restoration.test.ts).
