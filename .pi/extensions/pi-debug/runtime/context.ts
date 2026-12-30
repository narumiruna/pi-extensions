import { contentText, getCurrentTools, type Message } from "@earendil-works/pi-ai";
import { convertToLlm, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

function observe<T>(read: () => T): T | null {
  try {
    return read();
  } catch {
    // A missing API, invalid projection or unserializable schema must not disclose error text.
    return null;
  }
}

function size(bytes: number | null) {
  return { bytes, estimatedTokens: bytes === null ? null : Math.ceil(bytes / 4) };
}

function textBytes(messages: Message[], toolResults: boolean) {
  let bytes = 0;
  for (const { role, content } of messages) {
    if (role === "system" || (role === "toolResult") !== toolResults) continue;
    bytes += Buffer.byteLength(contentText(content, ""), "utf8");
  }
  return bytes;
}

function declarationBytes(messages: Message[]) {
  if (!messages.some((message) => message.role === "system" && (message.toolsAdded || message.toolsRemoved))) {
    return null;
  }
  return getCurrentTools(messages).reduce((total, tool) => total + Buffer.byteLength(JSON.stringify(tool), "utf8"), 0);
}

export function createContextMeter(pi: ExtensionAPI) {
  let skills: number | null = null;
  let extensionInstructions: number | null = null;

  function reset() {
    skills = null;
    extensionInstructions = null;
  }

  pi.on("before_agent_start", (event) => {
    reset();
    const options = event?.systemPromptOptions;
    if (!options || options.forceSystemPrompt !== undefined) return;
    skills = observe(() => {
      let bytes = 0;
      for (const skill of options.skills) {
        if (skill.disableModelInvocation) continue;
        bytes +=
          Buffer.byteLength(skill.name) + Buffer.byteLength(skill.description) + Buffer.byteLength(skill.filePath);
      }
      return bytes;
    });
    extensionInstructions = observe(() => {
      const visible = (options.selectedTools ?? []).filter((name) => !options.hiddenTools?.includes(name));
      const rules = options.customPrompt
        ? []
        : [...visible.flatMap((name) => options.toolGuidelines?.[name] ?? []), ...options.promptGuidelines];
      const inputs = [...Object.values(options.sections), ...new Set(rules.map((rule) => rule.trim()))];
      return inputs.reduce((total, input) => total + Buffer.byteLength(input), 0);
    });
  });

  function read(ctx: ExtensionContext) {
    const messages = observe(() => convertToLlm(ctx.sessionManager.buildSessionProjection().messages));
    return {
      scope:
        "Live Pi system prompt; last before_agent_start skill listing fields and custom sections and visible prompt/tool rules; current branch projection for replayed tool declaration JSON and message text only (no images, thinking or arguments).",
      heuristic: "Measured UTF-8 bytes; estimatedTokens = ceil(bytes / 4), not billable usage. Null means unavailable.",
      overlap:
        "Skill and extension inputs may overlap the prompt. Chat history excludes tool outputs. Do not sum categories.",
      systemPrompt: size(observe(() => Buffer.byteLength(ctx.getSystemPrompt(), "utf8"))),
      skills: size(skills),
      extensionInstructions: size(extensionInstructions),
      toolDefinitions: size(messages && observe(() => declarationBytes(messages))),
      chatHistory: size(messages && observe(() => textBytes(messages, false))),
      toolOutputs: size(messages && observe(() => textBytes(messages, true))),
    };
  }

  return { read, reset };
}
