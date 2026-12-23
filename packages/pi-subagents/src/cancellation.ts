import { awaitWithContext, BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";

export function abortError(message: string): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

export function throwIfAborted(signal: AbortSignal | undefined, message: string): void {
  if (signal?.aborted) throw abortError(message);
}

export async function waitForPromise<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  message: string,
): Promise<T> {
  if (!signal) return promise;
  try {
    return await awaitWithContext(promise, withAbortSignal(signal, BACKGROUND_CONTEXT));
  } catch (error) {
    throwIfAborted(signal, message);
    throw error;
  }
}
