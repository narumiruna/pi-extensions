import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

export async function requestAccount(
  pi: ExtensionAPI,
  channel: string,
  request: { signal: AbortSignal; session: object; provider: string } & Record<string, unknown>,
): Promise<{ reply: unknown } | undefined> {
  const responses: Promise<unknown>[] = [];
  const { signal } = request;
  signal.throwIfAborted();
  pi.events.emit(channel, {
    ...request,
    offer(reply: Promise<unknown>) {
      responses.push(Promise.resolve(reply).catch(() => undefined));
    },
  });
  if (!responses.length) return;
  if (responses.length !== 1) return { reply: undefined };
  const cancelled = Promise.withResolvers<undefined>();
  const cancel = () => cancelled.resolve(undefined);
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    const reply = await Promise.race([responses[0], cancelled.promise]);
    return { reply: responses.length === 1 && !signal.aborted ? reply : undefined };
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
