import { DEFAULT_MAX_BYTES, type ExtensionContext, truncateHead } from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, stripTerminalSequences } from "@earendil-works/pi-tui";
import type { SearchCommands } from "./commands.js";

const PROVIDER = "openai-codex";
const BASE = "https://chatgpt.com/backend-api";
const LOGIN = "Sign in to OpenAI Codex with /login in Pi to use Codex Search.";
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

class SearchError extends Error {}

function canonical(url: string | undefined) {
  return url === BASE || url === `${BASE}/` || url === `${BASE}/codex` || url === `${BASE}/codex/`;
}

function searchModel({ model, modelRegistry }: ExtensionContext) {
  const provider = modelRegistry.getProvider(PROVIDER);
  const selected =
    model?.provider === PROVIDER
      ? model
      : (modelRegistry.find(PROVIDER, "gpt-6.2-sol") ?? modelRegistry.getAll().find((m) => m.provider === PROVIDER));
  if (!selected || provider?.id !== PROVIDER || !provider.auth.oauth || !modelRegistry.isUsingOAuth(selected)) {
    throw new SearchError(LOGIN);
  }
  if (!canonical(provider.baseUrl) || !canonical(selected.baseUrl)) {
    throw new SearchError("Codex Search requires the standard ChatGPT backend.");
  }
  return selected.id;
}

function accountId(token: string): string {
  if (token.length <= 32_768 && /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) {
    try {
      const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString("utf8"));
      const id = claims?.["https://api.openai.com/auth"]?.chatgpt_account_id;
      if (typeof id === "string" && /^[\w-]{1,256}$/.test(id)) return id;
    } catch {
      // Never include token contents or decoder errors in a tool result.
    }
  }
  throw new SearchError(LOGIN);
}

function statusError(status: number) {
  const hints: Record<number, string> = {
    401: " Sign in again with /login.",
    403: " This account may not have access to Codex Search.",
    429: " Check your quota or rate limit.",
  };
  return new SearchError(`Codex Search failed (HTTP ${status}).${hints[status] ?? ""}`);
}

// Some responses put the source URL only in the out-of-band results.
function withSourceLinks(output: string, results: unknown[] = []) {
  const links = new Map<string, string>();
  for (const result of results) {
    if (!result || typeof result !== "object" || !("type" in result) || result.type !== "text_result") continue;
    const { url, ref_id } = result as { url?: unknown; ref_id?: unknown };
    if (typeof url !== "string" || !/^https?:\/\/\S+$/i.test(url) || !URL.canParse(url)) continue;
    if (links.has(url) || output.includes(url)) continue;
    const prefix = typeof ref_id === "string" && /^[\w-]+$/.test(ref_id) ? `[${ref_id}] ` : "";
    links.set(url, prefix + url);
  }
  return [output, ...links.values()].join("\n").trim();
}

async function readResponse(response: Response) {
  if (!response.ok || response.redirected) {
    void response.body?.cancel().catch(() => {});
    throw statusError(response.status);
  }
  const invalid = new SearchError("Codex Search returned an invalid response.");
  if (!response.body) throw invalid;
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) throw new SearchError("Codex Search response exceeded 2 MiB.");
    chunks.push(chunk);
  }
  let data: { output?: unknown; results?: unknown };
  try {
    data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw invalid;
  }
  if (typeof data?.output !== "string") throw invalid;
  const results: unknown[] | undefined = Array.isArray(data.results) ? data.results : undefined;
  const output = stripTerminalSequences(withSourceLinks(data.output, results))
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map(replaceControlCharacters)
    .join("\n");
  const preview = truncateHead(output);
  const head = preview.firstLineExceedsLimit
    ? new TextDecoder().decode(Buffer.from(output).subarray(0, DEFAULT_MAX_BYTES), { stream: true })
    : preview.content;
  return {
    text: preview.truncated ? `${head}\n[Truncated. Narrow the query or open a specific line.]` : head || "No results.",
    results,
  };
}

async function request(ctx: ExtensionContext, commands: SearchCommands, signal: AbortSignal) {
  signal.throwIfAborted();
  const id = ctx.sessionManager.getSessionId();
  const model = searchModel(ctx);
  const resolved = await ctx.modelRegistry.getProviderAuth(PROVIDER).catch(() => undefined);
  signal.throwIfAborted();
  const auth = resolved?.auth;
  if (!auth?.apiKey || (auth.baseUrl !== undefined && !canonical(auth.baseUrl)) || searchModel(ctx) !== model) {
    throw new SearchError(LOGIN);
  }
  const response = await fetch(`${BASE}/codex/alpha/search`, {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      Authorization: `Bearer ${auth.apiKey}`,
      "ChatGPT-Account-ID": accountId(auth.apiKey),
      "Content-Type": "application/json",
      originator: "pi-codex-search",
      "User-Agent": "pi-codex-search",
    },
    body: JSON.stringify({
      id,
      model,
      commands,
      settings: { allowed_callers: ["direct"], external_web_access: true },
      max_output_tokens: 10_000,
    }),
  });
  return readResponse(response);
}

export async function search(ctx: ExtensionContext, commands: SearchCommands, cancel?: AbortSignal) {
  if (!Object.values(commands).some((value) => Array.isArray(value) && value.length)) {
    throw new SearchError("Specify at least one search or page operation.");
  }
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = cancel ? AbortSignal.any([cancel, timeout]) : timeout;
  // Pi owns OAuth refresh and does not accept a signal on getProviderAuth.
  const aborted = Promise.withResolvers<never>();
  const onAbort = () => aborted.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([request(ctx, commands, signal), aborted.promise]);
  } catch (error) {
    if (cancel?.aborted) throw new SearchError("Codex Search cancelled.");
    if (timeout.aborted) throw new SearchError("Codex Search timed out after 60 seconds.");
    if (error instanceof SearchError) throw error;
    throw new SearchError("Could not reach Codex Search. Check your connection and try again.");
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}
