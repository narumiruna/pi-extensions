import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export const GOAL_COMPLETE_TOOL = "goal_complete";
export const GOAL_BLOCKED_TOOL = "goal_blocked";
export const GOAL_WAIT_TOOL = "goal_wait";
export const GOAL_TOOL_NAMES = [GOAL_COMPLETE_TOOL, GOAL_BLOCKED_TOOL, GOAL_WAIT_TOOL] as const;
const REQUIRED_GOAL_TOOL_NAMES = [GOAL_COMPLETE_TOOL, GOAL_BLOCKED_TOOL] as const;

export function mixedWaitCallIds(session: ExtensionContext["sessionManager"]) {
  let entry = session.getLeafEntry?.();
  while (entry) {
    if (entry.type === "message" && entry.message.role === "assistant") {
      const calls = entry.message.content.filter((block) => block.type === "toolCall");
      if (calls.length > 1 && calls.some((call) => call.name === GOAL_WAIT_TOOL)) {
        return new Set(calls.map((call) => call.id));
      }
      break;
    }
    entry = entry.parentId ? session.getEntry(entry.parentId) : undefined;
  }
  return new Set<string>();
}

export function goalToolsAvailable(pi: Pick<ExtensionAPI, "getActiveTools">) {
  const active = new Set(pi.getActiveTools());
  return REQUIRED_GOAL_TOOL_NAMES.every((name) => active.has(name));
}

export function assertGoalToolsAvailable(pi: Pick<ExtensionAPI, "getActiveTools">) {
  if (goalToolsAvailable(pi)) return;
  throw new Error(
    "goal_complete and goal_blocked are unavailable; include them in the active tool allowlist or leave the restrictive tool mode first.",
  );
}
