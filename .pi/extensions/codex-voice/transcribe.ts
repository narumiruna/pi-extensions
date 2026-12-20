import type { ModelRegistry } from "@earendil-works/pi-coding-agent";

const PROVIDER = "openai-codex";
const BASE = "https://chatgpt.com/backend-api";
const LOGIN = "Sign in to OpenAI Codex with /login in Pi to use voice input.";

export class TranscriptionError extends Error {}

function canonical(url: string | undefined) {
  return url === BASE || url === `${BASE}/` || url === `${BASE}/codex` || url === `${BASE}/codex/`;
}

export function checkLogin(registry: ModelRegistry) {
  const model = registry.getAll().find((candidate) => candidate.provider === PROVIDER);
  const provider = registry.getProvider(PROVIDER);
  if (
    !model ||
    provider?.id !== PROVIDER ||
    !provider.auth.oauth ||
    !registry.isUsingOAuth(model) ||
    !registry.getProviderAuthStatus(PROVIDER).configured
  ) {
    throw new TranscriptionError(LOGIN);
  }
  if (!canonical(provider.baseUrl) || !canonical(model.baseUrl)) {
    throw new TranscriptionError("Voice input requires the standard ChatGPT backend.");
  }
}

function accountId(token: string) {
  try {
    const parts = token.split(".");
    if (parts.length === 3 && parts.every((part) => /^[\w-]+$/.test(part))) {
      const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      const id = claims?.["https://api.openai.com/auth"]?.chatgpt_account_id;
      if (typeof id === "string" && /^[\w-]{1,256}$/.test(id)) return id;
    }
  } catch {
    // Never include the token or a parser error in a notification.
  }
  throw new TranscriptionError(LOGIN);
}

async function transcript(response: Response) {
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    const hint =
      response.status === 401
        ? " Sign in again with /login."
        : response.status === 403
          ? " This account may not have access."
          : response.status === 429
            ? " Check your quota or rate limit."
            : "";
    throw new TranscriptionError(`ChatGPT transcription failed (HTTP ${response.status}).${hint}`);
  }
  const reader = response.body.getReader();
  const bytes = Buffer.alloc(64 * 1024);
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value.length + length > bytes.length) {
      void reader.cancel().catch(() => {});
      throw new TranscriptionError("ChatGPT returned an oversized transcription.");
    }
    bytes.set(value, length);
    length += value.length;
  }
  let result: { text?: unknown };
  try {
    result = JSON.parse(bytes.toString("utf8", 0, length));
  } catch {
    throw new TranscriptionError("ChatGPT returned an invalid transcription response.");
  }
  const text = typeof result?.text === "string" ? result.text.trim() : "";
  if (!text) throw new TranscriptionError("No speech recognized. Check your microphone and try again.");
  // pasteToEditor frames its input with terminal escape sequences.
  if (/\p{Cc}/u.test(text.replace(/[\r\n\t]/g, "")))
    throw new TranscriptionError("Unsafe characters in transcription.");
  return text;
}

export async function transcribe(registry: ModelRegistry, audio: Blob, signal: AbortSignal) {
  signal.throwIfAborted();
  checkLogin(registry);
  const result = await registry.getProviderAuth(PROVIDER).catch(() => undefined);
  signal.throwIfAborted();
  checkLogin(registry);
  const auth = result?.auth;
  if (!auth?.apiKey || (auth.baseUrl !== undefined && !canonical(auth.baseUrl))) throw new TranscriptionError(LOGIN);
  const id = accountId(auth.apiKey);
  const body = new FormData();
  body.append("file", audio, "audio.wav");
  const response = await fetch(`${BASE}/transcribe`, {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      Authorization: `Bearer ${auth.apiKey}`,
      "ChatGPT-Account-ID": id,
      "User-Agent": "pi-codex-voice",
    },
    body,
  });
  return transcript(response);
}
