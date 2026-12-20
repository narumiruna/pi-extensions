import type { Grouping } from "./codex-history-types.js";
import { sanitizeDisplayText } from "./core.js";

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object.");
  return value as Record<string, unknown>;
}

export function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error("Expected a list.");
  return value;
}

export function label(value: unknown): string {
  if (typeof value !== "string") throw new Error("Expected a label.");
  return sanitizeDisplayText(value.replace(/\p{Bidi_Control}/gu, ""), 64) || "Unknown";
}

const categories = new Map(
  Object.entries({
    user: "Tasks",
    subagent: "Subagents",
    image_generation: "Image generation",
    automation: "Automations",
    guardian_review: "Auto review",
    guardian_classifier: "Auto review classifier",
    thread_title: "Thread title",
    system: "System",
    automated_review: "Auto review",
    agent_identity: "Workspace agents",
    memory_consolidation: "Memory consolidation",
    cli: "CLI",
    desktop_app: "Desktop app",
    vscode: "VS Code",
    web: "Web",
    work_web: "Work web",
    work_desktop: "Work desktop",
    work_mobile: "Work mobile",
    mobile: "Mobile",
    slack: "Slack",
    linear: "Linear",
    jetbrains: "JetBrains",
    sdk: "SDK",
    exec: "Exec",
    github: "GitHub",
    codex: "Codex",
    work: "Work",
    code_review: "Code review",
    github_code_review: "Code review",
    fast: "Fast",
    standard: "Standard",
    other: "Other",
  }),
);

const triggers = new Map(
  Object.entries({
    user: "User messages",
    composer: "User messages",
    goal: "Goals",
    composer_queue: "Queued messages",
    composer_queue_run_now: "Queued messages run now",
    automation_cron_scheduled: "Scheduled automations",
    automation_cron_run_now: "Automations run now",
    automation_heartbeat_scheduled: "Scheduled follow-ups",
    automation_heartbeat_run_now: "Follow-ups run now",
    app_tool_create_thread: "Agent-created tasks",
    app_tool_send_message: "Agent follow-ups",
    other: "Other",
  }),
);

export function category(value: unknown, group: Grouping): string {
  const key = label(value);
  if (key === "unknown") return "Unknown";
  if (group === "model") return key.toLowerCase() === "other" ? "Other" : key;
  return (group === "trigger" ? triggers : categories).get(key) ?? key;
}

function validDate(value: string): boolean {
  const time = Date.parse(value);
  return (
    /^\d{4}-\d\d-\d\d$/u.test(value) && Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
  );
}

export function timestamp(value: unknown): number {
  if (
    typeof value !== "string" ||
    !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/iu.test(value) ||
    !validDate(value.slice(0, 10))
  )
    throw new Error("Invalid report timestamp.");
  const time = Date.parse(value);
  if (!Number.isFinite(time)) throw new Error("Invalid report timestamp.");
  return time;
}

export function dateKey(value: unknown): string {
  if (typeof value === "string" && validDate(value)) return value;
  return new Date(timestamp(value)).toISOString().slice(0, 10);
}
