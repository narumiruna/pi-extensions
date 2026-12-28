# ADR: Bound Imagegen previews by raster size as well as file size

## Status

Accepted.

## Context

A compressed image that fits the 32 MiB file limit can still require a large
raster. Animated PNGs can multiply that cost across frames.

## Decision

In [artifact validation](../../packages/pi-codex-imagegen/src/artifacts.ts),
limit each side to 16,384 pixels and the area to 16,777,216 pixels. The
largest supported PNG pixel format, 16-bit RGBA, uses eight bytes per pixel.
This caps the pixel data at 128 MiB. Reject animation chunks and unknown
critical chunks rather than assume a single supported raster.

## Consequences

A long, thin image can fail the side limit even if it meets the area limit.
The raster bound is not a cap on total decoder memory: scanlines also have
filter bytes. See the [artifact tests](../../packages/pi-codex-imagegen/test/artifacts.test.ts).

Check the encoded length and alphabet before decoding. Node's
`Buffer.from` accepts invalid characters and missing padding. Require
the decoded bytes to encode back to the same Base64 string to reject
noncanonical encodings.
