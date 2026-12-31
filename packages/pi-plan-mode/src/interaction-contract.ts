import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { modeContractFromMessage } from "./mode-contract.js";

export type PlanInteractionMode = "questions" | "discussion";
export type InteractionRoute = "questions" | "text" | "discussion";
export const INTERACTION_CONTRACT_MESSAGE_TYPE = "plan-mode-interaction";

export function interactionRoute(
  mode: PlanInteractionMode,
  ctx: Pick<ExtensionContext, "mode" | "hasUI">,
): InteractionRoute {
  if (mode === "discussion") return "discussion";
  return ctx.hasUI && (ctx.mode === "tui" || ctx.mode === "rpc") ? "questions" : "text";
}

const DETAILS = {
  legacy: { version: 1, mode: "questions" },
  discussion: { version: 1, mode: "discussion" },
  questions: { version: 2, mode: "questions", route: "questions" },
  text: { version: 2, mode: "questions", route: "text" },
} as const;
type Variant = keyof typeof DETAILS;
export type InteractionDetails = (typeof DETAILS)[Variant];

export function interactionVariant(details: unknown): Variant | undefined {
  if (!isRecord(details)) return undefined;
  const { version, mode, route } = details;
  if (version === 1 && route === undefined) {
    if (mode === "discussion") return "discussion";
    if (mode === "questions") return "legacy";
  }
  if (version === 2 && mode === "questions" && (route === "questions" || route === "text")) return route;
  return undefined;
}

function questionsContract(instructions: string) {
  return `[PI PLAN MODE INTERACTION CONTRACT v2: QUESTIONS]
Plan Mode remains active with all read-only restrictions unchanged. Do not edit files, perform mutating actions, or implement the plan.
This overrides earlier instructions about how to ask, including any question count limit. Keep the current draft permissions and completion parameters.
${instructions}
Use the latest discussion. Do not replay stale questions or reopen a questionnaire. Enabling questionnaires does not itself start a model turn or open a questionnaire.
When the plan is decision-complete, call plan_mode_complete alone as the final action. Only the user can change the interaction mode.`;
}

const CONTRACTS: Record<Variant, string> = {
  questions:
    questionsContract(`Interactive questionnaires are available. If a material decision remains after exploration, call plan_mode_question instead of asking in plain text.
Group independent decisions in a single call. Questions are independent only if no answer changes another question's relevance, options, or recommendation. Ask prerequisites first and wait for the answers before asking dependent questions. Do not add filler or issue parallel questionnaires.
Only if the tool result's reason is ui_unavailable or cancelled may you ask one concise plain-text question instead. The cancelled flag alone is not enough.`),
  text: questionsContract(
    `Interactive UI is unavailable for this request. Do not call plan_mode_question, even to check availability. If a material decision remains, ask one concise plain-text question and wait for the answer. This is not free discussion.`,
  ),
  legacy: `[PI PLAN MODE INTERACTION CONTRACT v1: QUESTIONS]
Plan Mode remains active with all read-only restrictions unchanged. Do not edit files, perform mutating actions, or implement the plan.
The user has enabled questionnaires. Restore the original Plan-mode rule: every turn that advances or finalizes the plan must end with plan_mode_question when a material decision remains, or plan_mode_complete alone as the final action when the plan is decision-complete. If interactive UI is unavailable, ask one concise plain-text question instead.
Re-evaluate the current discussion after the next user message. Do not replay stale questions or reopen an earlier questionnaire. Enabling questionnaires does not itself start a model turn or open a questionnaire.
Only the user can change this interaction mode.`,
  discussion: `[PI PLAN MODE INTERACTION CONTRACT v1: DISCUSSION]
Plan Mode remains active with all read-only restrictions unchanged. Do not edit files, perform mutating actions, or implement the plan.
This contract overrides the original Plan-mode rule that each advancing or finalizing turn must end with plan_mode_question or plan_mode_complete. You may analyze, answer, ask natural plain-text questions, and end with ordinary text without calling either tool.
Do not call plan_mode_question or open questionnaires. Do not resume questionnaires automatically; only the user can enable them again. Discard unsubmitted questionnaire answers and do not replay stale questions.
When the plan is decision-complete, you may call plan_mode_complete alone as the final action to display and save the complete plan. Completion does not automatically open an action menu in discussion mode; the user can open /plan. Continue revisions through the existing complete-replacement plan flow, and use plain-text questions when decisions remain.`,
};

export function interactionDetails(variant: Variant) {
  return { ...DETAILS[variant] };
}

export function createInteractionContractMessage(variant: Variant, timestamp = Date.now()) {
  return {
    role: "custom" as const,
    customType: INTERACTION_CONTRACT_MESSAGE_TYPE,
    content: CONTRACTS[variant],
    display: false,
    details: interactionDetails(variant),
    timestamp,
  };
}

export function interactionContractFromMessage(message: unknown): Variant | undefined {
  const candidate = customMessage(message);
  if (candidate?.customType !== INTERACTION_CONTRACT_MESSAGE_TYPE || candidate.display !== false) return undefined;
  const variant = interactionVariant(candidate.details);
  return variant && candidate.content === CONTRACTS[variant] ? variant : undefined;
}

export function latestInteractionContract(messages: readonly unknown[]) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const route = interactionContractFromMessage(message);
    if (route) return { index, route };
    if (modeContractFromMessage(customMessage(message))) return undefined;
  }
  return undefined;
}

export function reconcileInteractionContract(messages: unknown[], expected: InteractionRoute): unknown[] {
  if (latestInteractionContract(messages)?.route === expected) return messages;
  return [...messages, createInteractionContractMessage(expected, 0)];
}

function customMessage(value: unknown): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  if (value.type === "custom_message") return value;
  if (value.type === "message") {
    return isRecord(value.message) && value.message.role === "custom" ? value.message : undefined;
  }
  return value.type === undefined && value.role === "custom" ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
