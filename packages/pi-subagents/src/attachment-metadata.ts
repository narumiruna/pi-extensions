import { hasControlCharacter } from "./validation.js";

export const MAX_ATTACHED_SKILLS = 16;
export const MAX_ATTACHED_EXTENSIONS = 16;
export const MAX_SELECTED_TOOLS = 64;
export const MAX_RESOURCE_PATH_BYTES = 4 * 1024;
export const MAX_TOOL_NAME_LENGTH = 128;

export function resolveToolName(value: unknown, kind: "work" | "extension"): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`Subagent ${kind} tool name is required.`);
  const name = value.trim();
  if (value.length > MAX_TOOL_NAME_LENGTH || hasControlCharacter(value) || /[,*?]/u.test(name) || /^[+-]/u.test(name)) {
    throw new Error(
      `Subagent ${kind} tool name must be exact: at most ${MAX_TOOL_NAME_LENGTH} characters without commas, controls, wildcards, or a leading + or -.`,
    );
  }
  return name;
}
