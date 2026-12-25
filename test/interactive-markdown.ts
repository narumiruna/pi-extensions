import type { MarkdownTheme } from "@earendil-works/pi-tui";

// Bare getMarkdownTheme() lacks the session-relative file resolver used in Pi's transcript.
export async function interactiveMarkdownTheme(cwd: string): Promise<MarkdownTheme> {
  const { InteractiveMode, SettingsManager } = await import("@earendil-works/pi-coding-agent");
  const getTheme = Reflect.get(InteractiveMode.prototype, "getMarkdownThemeWithSettings");
  return getTheme.call({ sessionManager: { getCwd: () => cwd }, settingsManager: SettingsManager.inMemory() });
}
