import { type Api, getSupportedThinkingLevels, type Model, type ModelThinkingLevel } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { GenerateText } from "./core.js";

type ModelContext = Pick<ExtensionContext, "modelRegistry" | "scopedModels">;

export function modelRef(model: Model<Api>): string {
  return `${model.provider}/${model.id}`;
}

export function availableModels({ modelRegistry, scopedModels = [] }: ModelContext): Model<Api>[] {
  const available = modelRegistry.getAvailable().filter((model) => model.api !== "pi-virtual");
  if (!scopedModels.length) return available;
  const scope = new Set(scopedModels.map(({ model }) => modelRef(model)));
  return available.filter((model) => scope.has(modelRef(model)));
}

export function createGenerator(ctx: ModelContext, model: string, level: ModelThinkingLevel): GenerateText {
  return async ({ instructions, input, signal }) => {
    const selected = availableModels(ctx).find((candidate) => modelRef(candidate) === model);
    if (!selected || !getSupportedThinkingLevels(selected).includes(level)) {
      throw new Error("Post-processing model or thinking level unavailable.");
    }
    const stream = ctx.modelRegistry.streamSimple(
      selected,
      { systemPrompt: instructions, messages: [{ role: "user", content: input, timestamp: Date.now() }] },
      level === "off" ? { signal } : { signal, reasoning: level },
    );
    const response = await stream.result();
    if (response.stopReason !== "stop" || response.endTurn === false || response.errorMessage) {
      throw new Error("Incomplete post-processing response.");
    }
    const parts: string[] = [];
    for (const part of response.content) {
      if (part.type === "thinking") continue;
      if (part.type !== "text" || typeof part.text !== "string") throw new Error("Expected a text response.");
      parts.push(part.text);
    }
    return parts.join("\n");
  };
}
