import type { ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ExtensionAttachment } from "./resource-attachments.js";

export const CHILD_COMMUNICATION_TOOL_NAMES = ["subagent_send", "subagent_wait"] as const;

export const JOB_STATES = ["queued", "running", "completed", "partial", "failed", "timed_out", "cancelled"] as const;

export type SubagentJobState = (typeof JOB_STATES)[number];

export const TERMINAL_JOB_STATES = new Set<SubagentJobState>([
  "completed",
  "partial",
  "failed",
  "timed_out",
  "cancelled",
]);

export const SUBAGENT_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly ModelThinkingLevel[];
export type SubagentThinkingLevel = (typeof SUBAGENT_THINKING_LEVELS)[number];

export interface ChildResult {
  state: Extract<SubagentJobState, "completed" | "partial" | "failed" | "timed_out" | "cancelled">;
  result?: string;
  error?: string;
  limitations: string[];
  truncated: boolean;
}

export interface BrokerCredentials {
  host: "127.0.0.1";
  port: number;
  token: string;
}

export interface ChildControl {
  send(message: string, signal?: AbortSignal): Promise<void>;
}

export type AccountBinding = {
  readonly version: 1;
  readonly name: string;
  readonly bindingId: string;
};

export type ChildAccount = {
  readonly entry: string;
  readonly binding: AccountBinding;
};

export interface ChildRequest {
  piExecutablePath?: string;
  task: string;
  tools: string[];
  skills: string[];
  mcpServers?: string[];
  extensions: ExtensionAttachment[];
  toolSources: Record<string, string[]>;
  provider: string;
  model: string;
  account?: ChildAccount;
  thinkingLevel: SubagentThinkingLevel;
  cwd: string;
  timeout?: number;
  projectTrusted: boolean;
  communication: BrokerCredentials;
  signal: AbortSignal;
  onControl?: (control: ChildControl) => void;
}

export interface JobSummary {
  jobId: string;
  state: SubagentJobState;
  createdAt: number;
  startedAt?: number;
  finishedAt?: number;
  timeout?: number;
  resultSummary?: string;
  errorSummary?: string;
}
