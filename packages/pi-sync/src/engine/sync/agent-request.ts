import type { AgentCandidate, AgentEvidence } from "./agent-candidate.js";

export interface AgentAcceptance {
  key: string;
  candidate: AgentCandidate;
  commitCandidate?: () => Promise<void>;
}
export class AgentResolutionRequired extends Error {
  constructor(
    readonly key: string,
    readonly evidence: AgentEvidence,
    readonly validate: (signal?: AbortSignal) => Promise<void>,
  ) {
    super("Agent resolution requires an unlocked inference phase.");
    this.name = "AgentResolutionRequired";
  }
}
