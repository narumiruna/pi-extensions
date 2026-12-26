import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { spawn as crossSpawn } from "cross-spawn";
import { commandPathValue, mergeEnvironment, resolveCommandPath } from "./command.js";
import { directoryUri } from "./files.js";
import { positionAt } from "./text-edits.js";
import type { CodeAction, JsonRpcMessage, LspDiagnostic, LspServerAdapter, ServerCommand } from "./types.js";

const PUBLISHED_DIAGNOSTICS_SETTLE_MS = 800;
const PROCESS_EXIT_GRACE_MS = 500;
const MAX_SERVER_MESSAGES = 4;
const MAX_MESSAGE_CHARS = 1_024;
const MAX_STDERR_CHARS = 4_096;

function cleanServerOutput(text: string) {
  return stripVTControlCharacters(text)
    .replace(/(?![\n\t])\p{Cc}|\p{Bidi_Control}/gu, "")
    .trim()
    .toWellFormed();
}

function documentKey(uri: string) {
  try {
    const filePath = path.normalize(fileURLToPath(uri));
    return process.platform === "win32" ? filePath.toLowerCase() : filePath;
  } catch {
    return uri;
  }
}

export class LspClient {
  #child?: ChildProcessWithoutNullStreams;
  #process?: ChildProcessWithoutNullStreams;
  #processExit?: Promise<void>;
  #buffer = Buffer.alloc(0);
  #nextId = 1;
  #pending = new Map<
    number,
    {
      resolve: (message: JsonRpcMessage) => void;
      reject: (reason: unknown) => void;
      timeout: NodeJS.Timeout;
    }
  >();
  #publishedDiagnostics = new Map<string, { version: number; diagnostics: LspDiagnostic[] }>();
  #diagnosticWaiters = new Map<
    string,
    Set<{
      onPublish: (publication: { version: number; diagnostics: LspDiagnostic[] }) => void;
      reject: (reason: unknown) => void;
      dispose: () => void;
    }>
  >();
  #stderr = "";
  #serverMessages: string[] = [];
  #serverCapabilities: Record<string, unknown> = {};
  #adapter: LspServerAdapter;
  #command: ServerCommand;
  #cwd: string;
  #timeoutMs: number;

  constructor(adapter: LspServerAdapter, command: ServerCommand, cwd: string, timeoutMs: number) {
    this.#adapter = adapter;
    this.#command = command;
    this.#cwd = cwd;
    this.#timeoutMs = timeoutMs;
  }

  async start() {
    const commandPath = resolveCommandPath(
      this.#command.command,
      this.#cwd,
      process.platform,
      commandPathValue(this.#adapter.env),
    );
    if (!commandPath) {
      throw new Error(
        `${this.#adapter.name} LSP command not found: ${this.#command.command}. ${this.#adapter.missingCommandHint}`,
      );
    }

    // Node cannot spawn batch files directly. cross-spawn invokes ComSpec and
    // safely quotes the command and argv; native executables keep native spawn.
    const spawnServer = process.platform === "win32" && /\.(?:bat|cmd)$/i.test(commandPath) ? crossSpawn : spawn;
    const child = spawnServer(commandPath, this.#command.args, {
      cwd: this.#cwd,
      env: mergeEnvironment(this.#adapter.env),
      stdio: "pipe",
    });
    this.#child = child;
    this.#process = child;
    this.#processExit = new Promise((resolve) => {
      const finish = () => {
        child.off("exit", finish);
        child.off("close", finish);
        resolve();
      };
      child.once("exit", finish);
      child.once("close", finish);
    });
    child.stdout.on("data", (chunk) => {
      try {
        this.#onData(chunk);
      } catch (error) {
        this.#fail(
          `${this.#adapter.name} LSP server sent invalid JSON-RPC data: ${formatErrorMessage(error)}.${this.#formatStderr()}`,
        );
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.#stderr = (this.#stderr + chunk).slice(-MAX_STDERR_CHARS);
    });
    child.stdin.on("error", (error) => {
      this.#fail(`${this.#adapter.name} LSP stdin write failed: ${formatErrorMessage(error)}.${this.#formatStderr()}`);
    });
    child.once("exit", (code, signal) => {
      if (this.#child === child) this.#child = undefined;
      if (this.#process === child) this.#process = undefined;
      const reason = signal ? `signal ${signal}` : `code ${code ?? "unknown"}`;
      this.#rejectPending(
        (id) => `${this.#adapter.name} LSP server exited before response ${id} (${reason}).${this.#formatStderr()}`,
      );
    });

    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", (error) => {
        const message = `${this.#adapter.name} LSP process failed to start: ${error.message}.${this.#formatStderr()}`;
        this.#rejectPending(message);
        if (this.#child === child) this.#child = undefined;
        if (this.#process === child) this.#process = undefined;
        reject(new Error(message));
      });
    });
  }

  async initialize(root: string) {
    const rootUri = directoryUri(root);
    const workspaceFolders = [{ uri: rootUri, name: path.basename(root) || "workspace" }];
    const response = await this.request("initialize", {
      processId: process.pid,
      rootUri,
      workspaceFolders,
      initializationOptions: this.#adapter.initialization ?? {},
      capabilities: {
        textDocument: {
          codeAction: {
            dynamicRegistration: false,
            codeActionLiteralSupport: {
              codeActionKind: {
                valueSet: [
                  "",
                  "quickfix",
                  "refactor",
                  "refactor.extract",
                  "refactor.inline",
                  "refactor.rewrite",
                  "source",
                  "source.organizeImports",
                  "source.fixAll",
                ],
              },
            },
            resolveSupport: { properties: ["edit"] },
          },
          diagnostic: { dynamicRegistration: false, relatedDocumentSupport: true },
          publishDiagnostics: {},
          synchronization: { didSave: true },
        },
        workspace: {
          configuration: true,
          workspaceEdit: { documentChanges: true },
          workspaceFolders: true,
        },
      },
    });
    this.#serverCapabilities =
      (response.result as { capabilities?: Record<string, unknown> } | undefined)?.capabilities ?? {};
    this.notify("initialized", {});
    if (this.#adapter.initialization) {
      this.notify("workspace/didChangeConfiguration", { settings: this.#adapter.initialization });
    }
  }

  didOpen(uri: string, text: string, languageId: string) {
    this.notify("textDocument/didOpen", {
      textDocument: { uri, languageId, version: 1, text },
    });
  }

  didClose(uri: string) {
    if (!this.#child) return false;
    this.notify("textDocument/didClose", {
      textDocument: { uri },
    });
    return true;
  }

  async diagnostics(uri: string) {
    if (!this.#serverCapabilities.diagnosticProvider) {
      return this.#waitForPublishedDiagnostics(
        uri,
        this.#adapter.pushDiagnosticsGraceMs
          ? {
              afterVersion: 0,
              diagnostics: [],
              waitMs: this.#adapter.pushDiagnosticsGraceMs,
            }
          : undefined,
      );
    }
    const published = this.#publishedDiagnostics.get(documentKey(uri));
    const afterVersion = published?.diagnostics.length ? published.version - 1 : (published?.version ?? 0);
    const response = await this.request("textDocument/diagnostic", {
      textDocument: { uri },
    });
    const result = response.result as { items?: LspDiagnostic[] } | undefined;
    const diagnostics = result?.items ?? [];
    if (diagnostics.length > 0 || !this.#adapter.pullDiagnosticsGraceMs) return diagnostics;
    return this.#waitForPublishedDiagnostics(uri, {
      afterVersion,
      diagnostics,
      waitMs: this.#adapter.pullDiagnosticsGraceMs,
    });
  }

  async codeActions(uri: string, text: string, diagnostics: LspDiagnostic[], kind: string) {
    const response = await this.request("textDocument/codeAction", {
      textDocument: { uri },
      range: { start: { line: 0, character: 0 }, end: positionAt(text, text.length) },
      context: { diagnostics, only: [kind] },
    });
    return (response.result as CodeAction[] | null | undefined) ?? [];
  }

  async resolveActions(actions: CodeAction[]) {
    const codeActionProvider = this.#serverCapabilities.codeActionProvider;
    const canResolve =
      typeof codeActionProvider === "object" &&
      codeActionProvider !== null &&
      (codeActionProvider as { resolveProvider?: boolean }).resolveProvider === true;

    const resolvedActions: CodeAction[] = [];
    for (const action of actions) {
      if (action.edit || !canResolve) {
        resolvedActions.push(action);
        continue;
      }

      const response = await this.request("codeAction/resolve", action);
      resolvedActions.push((response.result as CodeAction | undefined) ?? action);
    }

    return resolvedActions;
  }

  async shutdown() {
    const child = this.#process;
    const processExit = this.#processExit;
    if (!child || !processExit) return;

    if (this.#child === child) {
      try {
        await this.request("shutdown", null);
        this.notify("exit", undefined);
        if (await settlesWithin(processExit, PROCESS_EXIT_GRACE_MS)) return;
      } catch {}
    }

    this.close();
    if (await settlesWithin(processExit, PROCESS_EXIT_GRACE_MS)) return;
    child.kill("SIGKILL");
    await processExit;
  }

  close() {
    this.#rejectPending(`${this.#adapter.name} LSP request cancelled.`);

    if (this.#child && !this.#child.killed) this.#child.kill("SIGTERM");
    this.#child = undefined;
  }

  #rejectPending(message: string | ((id: number | "diagnostics") => string)) {
    for (const [id, pending] of this.#pending.entries()) {
      clearTimeout(pending.timeout);
      pending.reject(new Error(typeof message === "string" ? message : message(id)));
    }
    this.#pending.clear();
    for (const waiters of this.#diagnosticWaiters.values()) {
      for (const waiter of [...waiters]) {
        waiter.reject(new Error(typeof message === "string" ? message : message("diagnostics")));
      }
    }
    this.#diagnosticWaiters.clear();
  }

  #fail(message: string) {
    this.#rejectPending(message);
    if (this.#child && !this.#child.killed) this.#child.kill("SIGTERM");
    this.#child = undefined;
  }

  private request(method: string, params: unknown) {
    const id = this.#nextId++;

    return new Promise<JsonRpcMessage>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.#pending.delete(id);
        const context =
          method === "initialize" || method === "textDocument/diagnostic"
            ? this.#formatTimeoutContext()
            : this.#formatStderr();
        reject(new Error(`${this.#adapter.name} LSP request timed out: ${method}.${context}`));
      }, this.#timeoutMs);
      this.#pending.set(id, { resolve, reject, timeout });

      try {
        this.#send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        clearTimeout(timeout);
        this.#pending.delete(id);
        reject(error);
      }
    });
  }

  private notify(method: string, params: unknown) {
    this.#send(params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params });
  }

  #send(message: JsonRpcMessage) {
    if (!this.#child) throw new Error(`${this.#adapter.name} LSP server is not running.`);

    const body = JSON.stringify(message);
    try {
      this.#child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    } catch (error) {
      const errorMessage = `${this.#adapter.name} LSP stdin write failed: ${formatErrorMessage(error)}.${this.#formatStderr()}`;
      this.#fail(errorMessage);
      throw new Error(errorMessage);
    }
  }

  #onData(chunk: Buffer) {
    this.#buffer = Buffer.concat([this.#buffer, chunk]);

    while (true) {
      const separator = this.#buffer.indexOf("\r\n\r\n");
      if (separator < 0) return;

      const header = this.#buffer.subarray(0, separator).toString("utf8");
      const contentLength = /Content-Length:\s*(\d+)/i.exec(header)?.[1];
      if (!contentLength) throw new Error(`Invalid LSP response header: ${header}`);

      const bodyStart = separator + 4;
      const bodyLength = Number(contentLength);
      if (this.#buffer.length < bodyStart + bodyLength) return;

      const rawBody = this.#buffer.subarray(bodyStart, bodyStart + bodyLength).toString("utf8");
      this.#buffer = this.#buffer.subarray(bodyStart + bodyLength);
      this.#handleMessage(JSON.parse(rawBody) as JsonRpcMessage);
    }
  }

  #handleMessage(message: JsonRpcMessage) {
    if (Object.hasOwn(message, "id") && !message.method) {
      const pending = typeof message.id === "number" ? this.#pending.get(message.id) : undefined;
      if (!pending) return;

      clearTimeout(pending.timeout);
      this.#pending.delete(message.id as number);
      if (message.error) {
        pending.reject(new Error(`${this.#adapter.name} LSP error: ${message.error.message}`));
      } else {
        pending.resolve(message);
      }
      return;
    }

    if (message.method === "window/logMessage" && !Object.hasOwn(message, "id")) {
      const params = message.params as { type?: unknown; message?: unknown } | undefined;
      if (params?.type !== 1 && params?.type !== 2) return;
      if (typeof params.message !== "string") return;
      const text = cleanServerOutput(params.message.slice(0, MAX_MESSAGE_CHARS));
      if (!text) return;

      const severity = params.type === 1 ? "error" : "warning";
      const suffix = params.message.length > MAX_MESSAGE_CHARS ? "…" : "";
      this.#serverMessages.push(`${severity}: ${text}${suffix}`);
      if (this.#serverMessages.length > MAX_SERVER_MESSAGES) this.#serverMessages.shift();
      return;
    }

    if (message.method === "textDocument/publishDiagnostics") {
      const params = message.params as { uri?: string; diagnostics?: LspDiagnostic[] } | undefined;
      if (params?.uri) {
        const key = documentKey(params.uri);
        const previousVersion = this.#publishedDiagnostics.get(key)?.version ?? 0;
        const publication = {
          version: previousVersion + 1,
          diagnostics: params.diagnostics ?? [],
        };
        this.#publishedDiagnostics.set(key, publication);
        const waiters = this.#diagnosticWaiters.get(key);
        if (waiters) {
          for (const waiter of [...waiters]) waiter.onPublish(publication);
        }
      }
      return;
    }

    if (Object.hasOwn(message, "id") && message.method) {
      this.#respondToServerRequest(message);
    }
  }

  #waitForPublishedDiagnostics(
    uri: string,
    fallback?: { afterVersion: number; diagnostics: LspDiagnostic[]; waitMs: number },
  ) {
    const key = documentKey(uri);
    return new Promise<LspDiagnostic[]>((resolve, reject) => {
      let settleTimer: NodeJS.Timeout | undefined;
      let fallbackTimer: NodeJS.Timeout | undefined;
      let overallTimer: NodeJS.Timeout | undefined;
      let sawNonEmptyPublication = false;
      const afterVersion = fallback?.afterVersion ?? 0;

      const dispose = () => {
        if (settleTimer) clearTimeout(settleTimer);
        if (fallbackTimer) clearTimeout(fallbackTimer);
        if (overallTimer) clearTimeout(overallTimer);
        const set = this.#diagnosticWaiters.get(key);
        set?.delete(waiter);
        if (set && set.size === 0) this.#diagnosticWaiters.delete(key);
      };
      const settleWith = (diagnostics: LspDiagnostic[]) => {
        dispose();
        resolve(diagnostics);
      };
      const fail = (reason: unknown) => {
        dispose();
        reject(reason);
      };
      const onPublish = (publication: { version: number; diagnostics: LspDiagnostic[] }) => {
        if (publication.version <= afterVersion) return;
        if (fallback && publication.diagnostics.length === 0 && !sawNonEmptyPublication) return;
        sawNonEmptyPublication ||= publication.diagnostics.length > 0;
        if (fallbackTimer) clearTimeout(fallbackTimer);
        if (settleTimer) clearTimeout(settleTimer);
        settleTimer = setTimeout(
          () => settleWith(this.#publishedDiagnostics.get(key)?.diagnostics ?? []),
          this.#adapter.diagnosticsSettleMs ?? PUBLISHED_DIAGNOSTICS_SETTLE_MS,
        );
      };

      const waiter = { onPublish, reject: fail, dispose };
      const set = this.#diagnosticWaiters.get(key) ?? new Set<typeof waiter>();
      set.add(waiter);
      this.#diagnosticWaiters.set(key, set);

      if (fallback) {
        fallbackTimer = setTimeout(
          () => {
            const latest = this.#publishedDiagnostics.get(key);
            settleWith(latest && latest.version > afterVersion ? latest.diagnostics : fallback.diagnostics);
          },
          Math.min(fallback.waitMs, this.#timeoutMs),
        );
      }
      overallTimer = setTimeout(() => {
        const latest = this.#publishedDiagnostics.get(key);
        if (latest && latest.version > afterVersion) {
          settleWith(latest.diagnostics);
        } else if (fallback) {
          settleWith(fallback.diagnostics);
        } else {
          const reason = `${this.#adapter.name} LSP did not return diagnostics for ${uri} before timeout.`;
          fail(new Error(reason + this.#formatTimeoutContext()));
        }
      }, this.#timeoutMs);

      const existing = this.#publishedDiagnostics.get(key);
      if (existing) onPublish(existing);
    });
  }

  #respondToServerRequest(message: JsonRpcMessage) {
    if (message.method === "workspace/configuration") {
      const params = message.params as { items?: Array<{ section?: string }> } | undefined;
      this.#send({
        jsonrpc: "2.0",
        id: message.id,
        result: (params?.items ?? []).map((item) => this.#configurationValue(item.section)),
      });
      return;
    }

    if (message.method === "workspace/workspaceFolders") {
      const rootUri = directoryUri(this.#cwd);
      this.#send({
        jsonrpc: "2.0",
        id: message.id,
        result: [{ uri: rootUri, name: path.basename(this.#cwd) || "workspace" }],
      });
      return;
    }

    if (message.method === "client/registerCapability" || message.method === "client/unregisterCapability") {
      this.#send({ jsonrpc: "2.0", id: message.id, result: null });
      return;
    }

    this.#send({
      jsonrpc: "2.0",
      id: message.id,
      error: { code: -32601, message: `Method not found: ${message.method ?? "unknown"}` },
    });
  }

  #configurationValue(section: string | undefined) {
    if (!section) return this.#adapter.initialization ?? {};
    return this.#adapter.initialization?.[section] ?? {};
  }

  #formatTimeoutContext() {
    const messages = this.#serverMessages.join("\n");
    return (messages ? `\nServer warnings and errors:\n${messages}` : "") + this.#formatStderr();
  }

  #formatStderr() {
    const stderr = cleanServerOutput(this.#stderr);
    return stderr ? `\nServer stderr:\n${stderr}` : "";
  }
}

function formatErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function settlesWithin(promise: Promise<void>, timeoutMs: number) {
  return new Promise<boolean>((resolve) => {
    const timeout = setTimeout(() => resolve(false), timeoutMs);
    void promise.then(() => {
      clearTimeout(timeout);
      resolve(true);
    });
  });
}
