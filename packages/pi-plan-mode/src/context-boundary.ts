import { createHash } from "node:crypto";
import { VERSION } from "@earendil-works/pi-coding-agent";

export const CONTEXT_BOUNDARY_TYPE = "plan-mode-context-boundary";

export interface ContextBoundary {
  length: number;
  hash: string;
  view?: "transcript";
}

export interface ContextBoundaryUpgrade {
  version: 1;
  legacy: ContextBoundary;
  transcript: ContextBoundary;
}

export function planContextEvent(version = VERSION): "context" | "context_with_system" {
  const match = /^(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?(?:\+[\w.-]+)?$/u.exec(version);
  if (!match) return "context";
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  const modern = major > 0 || minor > 87 || (minor === 87 && (patch > 0 || !match[4]));
  return modern ? "context_with_system" : "context";
}

function contextHash(messages: readonly unknown[]) {
  return createHash("sha256").update(JSON.stringify(messages)).digest("hex");
}

export function createContextBoundary(messages: unknown[], fullTranscript = false): ContextBoundary {
  const base = { length: messages.length, hash: contextHash(messages) };
  return fullTranscript ? { ...base, view: "transcript" } : base;
}

export function parseContextBoundary(value: unknown): ContextBoundary | undefined {
  const boundary = value as Partial<ContextBoundary> | undefined;
  if (
    !boundary ||
    typeof boundary.length !== "number" ||
    !Number.isSafeInteger(boundary.length) ||
    boundary.length < 0 ||
    typeof boundary.hash !== "string" ||
    !/^[a-f0-9]{64}$/u.test(boundary.hash) ||
    (boundary.view !== undefined && boundary.view !== "transcript")
  )
    return undefined;
  const { length, hash, view } = boundary;
  return view ? { length, hash, view } : { length, hash };
}

function matches(messages: unknown[], boundary: ContextBoundary) {
  return boundary.length <= messages.length && contextHash(messages.slice(0, boundary.length)) === boundary.hash;
}

function systemMessage(value: unknown) {
  return (value as { role?: unknown } | undefined)?.role === "system";
}

export type LocateContextBoundary = (messages: unknown[], boundary: ContextBoundary) => number | undefined;

export const locateRawBoundary: LocateContextBoundary = (messages, boundary) =>
  matches(messages, boundary) ? boundary.length : undefined;

function legacyKey(boundary: ContextBoundary) {
  return `${boundary.length}:${boundary.hash}`;
}

export function createTranscriptBoundaryLocator(
  branch: readonly unknown[],
  persist: (upgrade: ContextBoundaryUpgrade) => void,
): LocateContextBoundary {
  const upgrades = new Map<string, ContextBoundary[]>();
  const remember = (legacy: ContextBoundary, transcript: ContextBoundary) => {
    const key = legacyKey(legacy);
    const available = upgrades.get(key) ?? [];
    available.push(transcript);
    upgrades.set(key, available);
  };
  for (const entry of branch) {
    const candidate = entry as
      | { type?: string; customType?: string; data?: Partial<ContextBoundaryUpgrade> }
      | undefined;
    if (candidate?.type !== "custom" || candidate.customType !== CONTEXT_BOUNDARY_TYPE || candidate.data?.version !== 1)
      continue;
    const legacy = parseContextBoundary(candidate.data.legacy);
    const transcript = parseContextBoundary(candidate.data.transcript);
    if (legacy && !legacy.view && transcript?.view === "transcript") remember(legacy, transcript);
  }
  return (messages, boundary) => {
    if (boundary.view === "transcript") return locateRawBoundary(messages, boundary);
    const upgraded = upgrades.get(legacyKey(boundary))?.findLast((value) => matches(messages, value));
    if (upgraded) return upgraded.length;
    const conversation = messages.filter((message) => !systemMessage(message));
    if (!matches(conversation, boundary)) return locateRawBoundary(messages, boundary);

    let seen = 0;
    const index = messages.findIndex((message) => !systemMessage(message) && seen++ === boundary.length);
    const position = index < 0 ? messages.length : index;
    const transcript = createContextBoundary(messages.slice(0, position), true);
    persist({ version: 1, legacy: boundary, transcript });
    remember(boundary, transcript);
    return position;
  };
}
