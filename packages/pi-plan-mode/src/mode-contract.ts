import { createHash } from "node:crypto";
import { buildPlanModePrompt } from "./prompt.js";

export const MODE_CONTRACT_MESSAGE_TYPE = "plan-mode-transition";
export const MODE_CONTRACT_VERSION = 1;
export type PlanModeContract = "plan" | "normal";

// Accept only the exact previous v1 contract, not arbitrary marker-prefixed prose.
// This preserves retained prefixes when upgrading the native-tool policy wording.
const PRE_NATIVE_MCP_PLAN_CONTRACT_SHA256 = "9d1dcbca0a8641ad639e54a843d1938bae14b5dab81c826e21a03fa525355f59";
const PLAN_CONTRACT_MARKER = `[PI PLAN MODE CONTRACT v${MODE_CONTRACT_VERSION}: PLAN]`;
const NORMAL_CONTRACT_MARKER = `[PI PLAN MODE CONTRACT v${MODE_CONTRACT_VERSION}: NORMAL]`;
const NORMAL_CONTRACT = `${NORMAL_CONTRACT_MARKER}
Plan Mode is no longer active.
Follow the user's current Normal-mode request and ordinary system instructions.
Earlier Plan-mode restrictions no longer apply, but retain the planning conversation as context.
The visible tool schemas are session capabilities; use only tools appropriate for the current request.`;

interface ContractMessage {
  role?: string;
  customType?: string;
  content?: unknown;
  details?: unknown;
}

export function modeContractContent(mode: PlanModeContract) {
  return mode === "plan" ? `${PLAN_CONTRACT_MARKER}\n${buildPlanModePrompt()}` : NORMAL_CONTRACT;
}

export function createModeContractMessage(mode: PlanModeContract, timestamp = Date.now(), publicationId?: string) {
  return {
    role: "custom" as const,
    customType: MODE_CONTRACT_MESSAGE_TYPE,
    content: modeContractContent(mode),
    display: false,
    details: { version: MODE_CONTRACT_VERSION, mode, ...(publicationId ? { publicationId } : {}) },
    timestamp,
  };
}

export function modeContractFromMessage(message: unknown): PlanModeContract | undefined {
  const candidate = unwrapMessage(message);
  if (candidate.customType !== MODE_CONTRACT_MESSAGE_TYPE) return undefined;
  if (candidate.content === modeContractContent("plan")) return "plan";
  if (candidate.content === modeContractContent("normal")) return "normal";
  if (
    typeof candidate.content === "string" &&
    createHash("sha256").update(candidate.content).digest("hex") === PRE_NATIVE_MCP_PLAN_CONTRACT_SHA256
  )
    return "plan";
  return undefined;
}

export function hasModeContractArtifact(messages: readonly unknown[]) {
  return messages.some((message) => unwrapMessage(message).customType === MODE_CONTRACT_MESSAGE_TYPE);
}

export function latestModeContract(messages: readonly unknown[]) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const mode = modeContractFromMessage(messages[index]);
    if (mode) return { index, mode };
  }
  return undefined;
}

export function modeContractPublicationId(message: unknown): string | undefined {
  const details = unwrapMessage(message).details as { publicationId?: unknown } | undefined;
  return typeof details?.publicationId === "string" ? details.publicationId : undefined;
}

export function modeContractRestorationHash(message: unknown): string | undefined {
  const details = unwrapMessage(message).details as { restorationHash?: unknown } | undefined;
  return typeof details?.restorationHash === "string" ? details.restorationHash : undefined;
}

function unwrapMessage(message: unknown): ContractMessage {
  const entry = message as { message?: unknown } | undefined;
  return (entry?.message ?? message ?? {}) as ContractMessage;
}
