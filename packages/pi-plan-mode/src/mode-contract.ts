import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { buildPlanModePrompt } from "./prompt.js";

export const MODE_CONTRACT_MESSAGE_TYPE = "plan-mode-transition";
export const MODE_CONTRACT_VERSION = 1;
export type PlanModeContract = "plan" | "normal";

const LEGACY_PLAN_CONTRACT_HASHES = new Set([
  "9d1dcbca0a8641ad639e54a843d1938bae14b5dab81c826e21a03fa525355f59",
  "6e2b4c8d18665ce43408a0b2f04a099fb1b0d7eaa9382c21f821c571ac547cfa",
  "ef646020486c16c55aa7c467bc87d0d7686cd8c0808c82111feeec44746bb04c",
]);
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

let historicalPlan: string | undefined;

export function previousPlanContract() {
  if (historicalPlan === undefined) {
    const path = createRequire(import.meta.url).resolve("#pre-tool-question-plan-contract");
    historicalPlan = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  }
  return historicalPlan;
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
    LEGACY_PLAN_CONTRACT_HASHES.has(createHash("sha256").update(candidate.content).digest("hex"))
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
