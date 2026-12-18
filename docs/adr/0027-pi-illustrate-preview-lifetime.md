# ADR: Tie Illustrate rendering to the session, not the tool row

## Status

Accepted.

## Context

Pi can recreate ordinary tool rows without disposing the old components.
A row therefore cannot reliably stop a pending resize or release a worker.
A worker can also be inside a synchronous native resvg call when the session
ends.

## Decision

Let [PreviewSession](../../packages/pi-illustrate/src/preview-session.ts)
own the renderer, listeners, timers and image cache. Rows report demand.
Keep only a weak reference to the redraw callback. Cancel obsolete work by
record and ignore late results. Retry only a full queue, without redrawing:
waiting for capacity changes nothing on screen.

Run native work in a child process rather than a JavaScript worker thread
so [Rasterizer](../../packages/pi-illustrate/src/rasterizer.ts) can stop it
with `SIGKILL`. Give imports a separate startup deadline and start the work
deadline on readiness. A false return from `kill` can race with exit. Keep
the slot until exit or close, except when spawning fails and no exit event
is guaranteed.

## Consequences

Moving a preview can reuse the cached Kitty transmission without another
PNG upload. A changed bitmap or geometry requires new output. A full
preview cache must not discard the completed tool result or its optional
model snapshot.

The [preview tests](../../packages/pi-illustrate/test/preview-session.test.ts)
cover reuse and cancellation. The [worker lifecycle tests](../../packages/pi-illustrate/test/rasterizer-lifecycle.test.ts)
cover slot release, and the [native cancellation test](../../packages/pi-illustrate/test/rasterizer-native-cancel.test.ts)
checks interruption during a synchronous call.
