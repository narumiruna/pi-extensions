import { createHash } from "node:crypto";
import { convertToLlm } from "@earendil-works/pi-coding-agent";
import {
  createImplementationContextMessage,
  isCurrentImplementationContext,
  messageContainsExactPlanModeImplementationHandoff,
} from "./message-transform.js";
import {
  createModeContractMessage,
  latestModeContract,
  modeContractFromMessage,
  modeContractPublicationId,
  modeContractRestorationHash,
  type PlanModeContract,
  previousPlanContract,
} from "./mode-contract.js";
import type { ActiveImplementationPlan } from "./state.js";

export const CONTEXT_RESTORATION_TYPE = "plan-mode-context-restoration";

interface Boundary {
  length: number;
  hash: string;
}

type Restoration = { boundary: Boundary } & (
  | { version: 1 | 2; kind: "mode"; mode: PlanModeContract; publicationId?: string }
  | { version: 1; kind: "implementation"; implementationId: string }
);

type Persist = (record: Restoration) => void;

export function contextRestorations(branch: readonly unknown[]): Restoration[] {
  return branch.flatMap((entry) => {
    const candidate = entry as { type?: string; customType?: string; data?: Partial<Restoration> } | undefined;
    const data = candidate?.data;
    const boundary = data?.boundary;
    if (
      candidate?.type !== "custom" ||
      candidate.customType !== CONTEXT_RESTORATION_TYPE ||
      (data?.version !== 1 && !(data?.version === 2 && data.kind === "mode" && data.mode === "plan")) ||
      !boundary ||
      !Number.isSafeInteger(boundary.length) ||
      boundary.length < 0 ||
      typeof boundary.hash !== "string" ||
      !/^[a-f0-9]{64}$/u.test(boundary.hash)
    )
      return [];
    if (
      data.kind === "mode" &&
      (data.mode === "plan" || data.mode === "normal") &&
      (data.publicationId === undefined || typeof data.publicationId === "string")
    ) {
      return [data as Restoration];
    }
    return data.kind === "implementation" && typeof data.implementationId === "string" ? [data as Restoration] : [];
  });
}

function fingerprint(messages: unknown[]) {
  const visible = convertToLlm(messages as Parameters<typeof convertToLlm>[0]).map((message) => {
    switch (message.role) {
      case "system":
        return [message.role, message.content, message.sections, message.toolsAdded, message.toolsRemoved];
      case "assistant":
        return [message.role, message.content, message.provider, message.model, message.api, message.stopReason];
      case "toolResult":
        return [message.role, message.content, message.toolName, message.toolCallId, message.isError];
      default:
        return [message.role, message.content];
    }
  });
  return createHash("sha256").update(JSON.stringify(visible)).digest("hex");
}

function boundaryAtTail(messages: unknown[]): Boundary {
  return { length: messages.length, hash: fingerprint(messages) };
}

function matchesBoundary(messages: unknown[], boundary: Boundary) {
  return boundary.length <= messages.length && fingerprint(messages.slice(0, boundary.length)) === boundary.hash;
}

function replayAtBoundary(
  messages: unknown[],
  boundary: Boundary,
  canonical: unknown,
  isLateCopy: (message: unknown) => boolean,
) {
  return [
    ...messages.slice(0, boundary.length),
    canonical,
    ...messages.slice(boundary.length).filter((message) => !isLateCopy(message)),
  ];
}

function restoredModeMessage(record: Extract<Restoration, { kind: "mode" }>) {
  const canonical = createModeContractMessage(record.mode, 0, record.publicationId);
  if (record.mode === "plan" && record.version === 1) canonical.content = previousPlanContract();
  return { ...canonical, details: { ...canonical.details, restorationHash: record.boundary.hash } };
}

export function restoreModeContext(
  messages: unknown[],
  restorations: readonly Restoration[],
  expected: PlanModeContract,
  publicationId: string | undefined,
  persist: Persist,
) {
  let result = messages;
  for (const record of restorations) {
    if (record.kind !== "mode" || !matchesBoundary(result, record.boundary)) continue;
    result = replayAtBoundary(
      result,
      record.boundary,
      restoredModeMessage(record),
      (message) =>
        modeContractFromMessage(message) === record.mode &&
        (modeContractRestorationHash(message) === record.boundary.hash ||
          (record.publicationId !== undefined && modeContractPublicationId(message) === record.publicationId)),
    );
  }
  if (latestModeContract(result)?.mode === expected) return result;
  const record = {
    version: expected === "plan" ? 2 : 1,
    kind: "mode",
    mode: expected,
    publicationId,
    boundary: boundaryAtTail(result),
  } as const;
  persist(record);
  return [...result, restoredModeMessage(record)];
}

export function restoreImplementationContext(
  messages: unknown[],
  restorations: readonly Restoration[],
  implementation: ActiveImplementationPlan,
  persist: Persist,
) {
  const isEquivalent = (message: unknown) =>
    isCurrentImplementationContext(message, implementation) ||
    messageContainsExactPlanModeImplementationHandoff(message, implementation.plan);
  const record = restorations.findLast(
    (entry) =>
      entry.kind === "implementation" &&
      entry.implementationId === implementation.id &&
      matchesBoundary(messages, entry.boundary),
  );
  if (record)
    return replayAtBoundary(
      messages,
      record.boundary,
      createImplementationContextMessage(implementation),
      isEquivalent,
    );

  const index = messages.findIndex(isEquivalent);
  if (index >= 0) return messages.filter((message, i) => i <= index || !isEquivalent(message));
  persist({
    version: 1,
    kind: "implementation",
    implementationId: implementation.id,
    boundary: boundaryAtTail(messages),
  });
  return [...messages, createImplementationContextMessage(implementation)];
}
