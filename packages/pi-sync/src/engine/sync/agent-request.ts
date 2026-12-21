import type { Api, AssistantMessage, AssistantMessageEvent, Model } from "@earendil-works/pi-ai";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";
import type { CommandOptions } from "../commands/command-types.js";
import type { EngineContext } from "../host.js";
import type { AnySyncConfig } from "../settings/settings-types.js";
import type { AgentCandidate, AgentEvidence } from "./agent-candidate.js";

export interface EngineModelStream extends AsyncIterable<AssistantMessageEvent> {
  result(): Promise<AssistantMessage>;
}
export interface EngineModelRegistry {
  streamSimple(...args: Parameters<ModelRegistry["streamSimple"]>): EngineModelStream;
}

export interface AgentContext extends EngineContext {
  model?: Model<Api>;
  modelUnavailableReason?: string;
  modelRegistry: EngineModelRegistry;
  validateModel?(): Promise<void>;
  backgroundAuthorized?(config?: AnySyncConfig): boolean;
}

export interface AgentCommandOptions extends CommandOptions {
  agentAcceptance?: AgentAcceptance;
  agentRetryRefusal?: boolean;
  background?: NonNullable<CommandOptions["background"]> & {
    reserve?(key: string, signal?: AbortSignal): Promise<void>;
  };
}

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
