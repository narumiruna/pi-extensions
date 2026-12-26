import * as fs from "node:fs";
import { isMcpServerSelection } from "./mcp-selection.js";
import {
  type AccountBinding,
  type BrokerCredentials,
  type ChildAccount,
  SUBAGENT_THINKING_LEVELS,
  type SubagentThinkingLevel,
} from "./types.js";

export const BROKER_CREDENTIAL_FD = 3;
export const BROKER_CREDENTIAL_FD_ENV = "PI_SUBAGENT_BROKER_FD";
export const CHILD_READINESS_FD = 4;
export const CHILD_READINESS_FD_ENV = "PI_SUBAGENT_READINESS_FD";
export const MAX_READINESS_FRAME_BYTES = 16 * 1024;

export const MAX_BOOTSTRAP_BYTES = 16 * 1024;
const MAX_EXPECTED_TOOLS = 66;
const MAX_TOOL_NAME_LENGTH = 128;
const READINESS_STATE_KEY = Symbol.for("@narumitw/pi-subagents/child-readiness");

export interface ChildSelection {
  provider: string;
  model: string;
  thinkingLevel: SubagentThinkingLevel;
  account?: AccountBinding;
}

export interface ChildMcpSelection {
  servers: string[];
  projectTrusted: boolean;
}

export interface ChildBootstrap {
  communication: BrokerCredentials;
  expectedTools: string[];
  selection: ChildSelection;
  mcp?: ChildMcpSelection;
}

interface CapturedReadiness {
  refresh?: (signal: AbortSignal) => Promise<boolean>;
  fd: number;
  expectedTools: string[];
  selection: ChildSelection;
  mcp?: ChildMcpSelection;
}

export interface CapturedChildBootstrap extends ChildBootstrap {
  readinessFd?: number;
}

export function childBootstrapEnvironment(expectReadiness: boolean): NodeJS.ProcessEnv {
  return {
    [BROKER_CREDENTIAL_FD_ENV]: String(BROKER_CREDENTIAL_FD),
    ...(expectReadiness ? { [CHILD_READINESS_FD_ENV]: String(CHILD_READINESS_FD) } : {}),
  };
}

export function serializeChildBootstrap(bootstrap: ChildBootstrap): string {
  if (Object.hasOwn(bootstrap.selection, "account") && !isAccountBinding(bootstrap.selection.account)) {
    throw new Error("Invalid pi-subagents account binding.");
  }
  return JSON.stringify(bootstrap);
}

export function assertChildBootstrapCapacity(
  expectedTools: string[],
  selection: ChildSelection,
  mcp?: ChildMcpSelection,
): void {
  const serialized = serializeChildBootstrap({
    communication: { host: "127.0.0.1", port: 65_535, token: "f".repeat(64) },
    expectedTools,
    selection,
    mcp,
  });
  if (Buffer.byteLength(serialized, "utf8") > MAX_BOOTSTRAP_BYTES) {
    throw new Error(
      `Subagent tools and model selection exceed the ${MAX_BOOTSTRAP_BYTES}-byte child bootstrap size limit${mcp ? " (including MCP server names)" : ""}.`,
    );
  }
}

export function captureChildBootstrap(
  readBootstrap: () => string = readBootstrapPipe,
  refresh?: (credentials: BrokerCredentials, signal: AbortSignal) => Promise<boolean>,
): CapturedChildBootstrap | undefined {
  const credentialDescriptor = process.env[BROKER_CREDENTIAL_FD_ENV];
  const readinessDescriptor = process.env[CHILD_READINESS_FD_ENV];
  delete process.env[BROKER_CREDENTIAL_FD_ENV];
  delete process.env[CHILD_READINESS_FD_ENV];
  setCapturedReadiness(undefined);
  if (credentialDescriptor === undefined) {
    if (readinessDescriptor !== undefined) throw new Error("Unexpected pi-subagents readiness descriptor.");
    return undefined;
  }
  if (credentialDescriptor !== String(BROKER_CREDENTIAL_FD)) {
    throw new Error("Invalid pi-subagents broker credential descriptor.");
  }
  let serialized: string;
  try {
    serialized = readBootstrap();
  } catch {
    throw new Error("Unable to read pi-subagents child bootstrap.");
  }
  if (Buffer.byteLength(serialized, "utf8") > MAX_BOOTSTRAP_BYTES) {
    throw new Error("Invalid pi-subagents child bootstrap.");
  }
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new Error("Invalid pi-subagents child bootstrap.");
  }
  if (!isChildBootstrap(value)) throw new Error("Invalid pi-subagents child bootstrap.");

  if (value.selection.account) Object.freeze(value.selection.account);
  if (value.expectedTools.length > 0) {
    if (readinessDescriptor !== String(CHILD_READINESS_FD)) {
      throw new Error("Invalid pi-subagents readiness descriptor.");
    }
    setCapturedReadiness({
      fd: CHILD_READINESS_FD,
      ...(value.selection.account && refresh
        ? { refresh: (signal: AbortSignal) => refresh(value.communication, signal) }
        : {}),
      expectedTools: [...value.expectedTools],
      selection: { ...value.selection },
      ...(value.mcp ? { mcp: { ...value.mcp, servers: [...value.mcp.servers] } } : {}),
    });
    return { ...value, selection: { ...value.selection }, readinessFd: CHILD_READINESS_FD };
  }
  if (readinessDescriptor !== undefined) throw new Error("Unexpected pi-subagents readiness descriptor.");
  setCapturedReadiness(undefined);
  return value;
}

export function takeCapturedReadiness(): CapturedReadiness | undefined {
  const store = globalThis as unknown as Record<symbol, CapturedReadiness | undefined>;
  const readiness = store[READINESS_STATE_KEY];
  delete store[READINESS_STATE_KEY];
  return readiness;
}

function setCapturedReadiness(readiness: CapturedReadiness | undefined): void {
  const store = globalThis as unknown as Record<symbol, CapturedReadiness | undefined>;
  if (readiness) store[READINESS_STATE_KEY] = readiness;
  else delete store[READINESS_STATE_KEY];
}

function readBootstrapPipe(): string {
  try {
    return fs.readFileSync(BROKER_CREDENTIAL_FD, "utf8");
  } finally {
    try {
      fs.closeSync(BROKER_CREDENTIAL_FD);
    } catch {
      // The descriptor may already be closed after a failed read.
    }
  }
}

function isChildBootstrap(value: unknown): value is ChildBootstrap {
  if (!isRecord(value) || Object.keys(value).length !== (Object.hasOwn(value, "mcp") ? 4 : 3)) return false;
  if (!isBrokerCredentials(value.communication) || !isChildSelection(value.selection)) return false;
  if (!Array.isArray(value.expectedTools) || value.expectedTools.length > MAX_EXPECTED_TOOLS) return false;
  if (value.selection.account && value.expectedTools.length === 0) return false;
  if (Object.hasOwn(value, "mcp")) {
    const mcp = value.mcp;
    if (
      !isRecord(mcp) ||
      Object.keys(mcp).length !== 2 ||
      !isMcpServerSelection(mcp.servers) ||
      mcp.servers.length === 0 ||
      value.expectedTools.length === 0 ||
      typeof mcp.projectTrusted !== "boolean"
    )
      return false;
  }
  return value.expectedTools.every(
    (tool) =>
      typeof tool === "string" &&
      tool.length > 0 &&
      tool.length <= MAX_TOOL_NAME_LENGTH &&
      !tool.includes(",") &&
      !hasControlCharacter(tool),
  );
}

export function isAccountBinding(value: unknown): value is AccountBinding {
  if (!isRecord(value) || Reflect.ownKeys(value).length !== 3) return false;
  for (const key of ["version", "name", "bindingId"]) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !("value" in field)) return false;
  }
  return (
    value.version === 1 &&
    typeof value.name === "string" &&
    /^[A-Za-z0-9._-]{1,64}$/u.test(value.name) &&
    typeof value.bindingId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value.bindingId)
  );
}

export function redactChildAccount(text: string, account?: ChildAccount): string {
  if (!account) return text;
  if (text.includes(account.binding.bindingId)) return "[private child output withheld]";
  return text
    .replaceAll(account.entry, "[attachment path]")
    .replaceAll(account.entry.replaceAll("\\", "/"), "[attachment path]")
    .replaceAll(JSON.stringify(account.entry).slice(1, -1), "[attachment path]");
}

function isChildSelection(value: unknown): value is ChildSelection {
  if (!isRecord(value) || Object.keys(value).length !== (Object.hasOwn(value, "account") ? 4 : 3)) return false;
  if (Object.hasOwn(value, "account") && !isAccountBinding(value.account)) return false;
  return (
    [value.provider, value.model].every(
      (id) => typeof id === "string" && id.trim().length > 0 && !hasControlCharacter(id),
    ) && SUBAGENT_THINKING_LEVELS.includes(value.thinkingLevel as SubagentThinkingLevel)
  );
}

function isBrokerCredentials(value: unknown): value is BrokerCredentials {
  if (!isRecord(value) || Object.keys(value).length !== 3) return false;
  return (
    value.host === "127.0.0.1" &&
    Number.isSafeInteger(value.port) &&
    (value.port as number) >= 1 &&
    (value.port as number) <= 65_535 &&
    typeof value.token === "string" &&
    /^[a-f0-9]{64}$/u.test(value.token)
  );
}

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
