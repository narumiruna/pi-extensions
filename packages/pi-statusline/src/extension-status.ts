import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { getAgentDir, type Theme, type ThemeColor } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { sanitizeTerminalText } from "@narumitw/pi-tui-kit/terminal-text";
import { closeStatusStyle } from "./ansi.js";
import type { ExtensionStatusMetadata, ExtensionStatusPresentation } from "./extension-status-metadata.js";
import { powerlineExtensionSeparator } from "./powerline.js";
import { DEFAULT_EXTENSION_STATUS_ICONS } from "./settings.js";
import type { StatuslineConfig } from "./types.js";

export type ExtensionStatusIconAliasMap = ReadonlyMap<string, readonly string[]>;
export interface ExtensionStatusRuntime {
  duplicateExtensions: string[];
  extensionStatusIconAliases: ExtensionStatusIconAliasMap;
  extensionStatusMetadata?: ExtensionStatusMetadata;
}

const STATUSLINE_KEY = "statusline";
const COMPATIBLE_STATUS_ICON_KEYS: Readonly<Record<string, string>> = {
  retry: "unknown-error-retry",
  sync: "pisync",
  "unknown-error-retry": "retry",
  pisync: "sync",
};
const EMPTY_EXTENSION_STATUS_ICON_ALIASES: ExtensionStatusIconAliasMap = new Map();
function extensionStatusSeparator(config: StatuslineConfig, theme: Theme, trueColor: boolean): string {
  return powerlineExtensionSeparator(theme, config.palettePreset, trueColor);
}

export function formatExtensionStatuses(
  statuses: ReadonlyMap<string, string>,
  theme: Theme,
  config: StatuslineConfig,
  runtime: ExtensionStatusRuntime,
  hiddenKeys: ReadonlySet<string> = new Set(),
  trueColor = true,
  inherit = false,
): string {
  runtime.extensionStatusMetadata?.reconcile(statuses);
  const separator = inherit ? " • " : extensionStatusSeparator(config, theme, trueColor);
  const bodyTheme: Pick<Theme, "fg"> = inherit
    ? { fg: (color, text) => (color === "muted" ? text : theme.fg(color, text)) }
    : theme;
  const aliases = runtime.extensionStatusIconAliases;
  const visibleStatuses = [
    ...formatDuplicateExtensionStatus(runtime, theme),
    ...[...statuses.entries()]
      .filter(([key, value]) => key !== STATUSLINE_KEY && !hiddenKeys.has(key) && value.trim().length > 0)
      .map(([key, value]) => {
        const presentation = runtime.extensionStatusMetadata?.get(key, value);
        return presentation
          ? formatCompactExtensionStatus(key, value, presentation, theme, config, aliases, bodyTheme)
          : formatExtensionStatus(key, value, theme, config, aliases, bodyTheme);
      })
      .filter((status) => status.length > 0),
  ].slice(0, 5);

  return (inherit ? visibleStatuses.map(closeStatusStyle) : visibleStatuses).join(separator);
}

export function formatExtensionStatus(
  key: string,
  value: string,
  theme: Pick<Theme, "fg">,
  config: Pick<StatuslineConfig, "extensionStatusIcons">,
  extensionStatusIconAliases: ExtensionStatusIconAliasMap = EMPTY_EXTENSION_STATUS_ICON_ALIASES,
  bodyTheme: Pick<Theme, "fg"> = theme,
): string {
  const status = splitExtensionStatusIcon(stripExtensionStatusPrefix(key, value));
  const text = simplifyExtensionStatusText(status.text);
  const color = extensionColor(key, value);
  const textColor = color === "warning" ? "warning" : "muted";
  const icon = extensionStatusIcon(key, status.icon, config.extensionStatusIcons, extensionStatusIconAliases);
  const renderedText = bodyTheme.fg(textColor, text);
  return icon ? `${theme.fg(color, icon)} ${renderedText}` : renderedText;
}

function formatCompactExtensionStatus(
  key: string,
  value: string,
  presentation: ExtensionStatusPresentation,
  theme: Pick<Theme, "fg">,
  config: Pick<StatuslineConfig, "extensionStatusIcons">,
  aliases: ExtensionStatusIconAliasMap,
  bodyTheme: Pick<Theme, "fg">,
): string {
  if (presentation.activity === "idle") return "";
  const status = splitExtensionStatusIcon(
    stripExtensionStatusPrefix(sanitizeTerminalText(key), sanitizeTerminalText(value)),
  );
  const icon = sanitizeTerminalText(extensionStatusIcon(key, status.icon, config.extensionStatusIcons, aliases));
  const bodies = {
    checking: "…",
    working: "↻",
    pushing: "↑",
    pulling: "↓",
    resolving: "AI",
    retry: `retry: ${presentation.reason}`,
    blocked: `! ${presentation.reason}`,
    "local-change": "⇡",
    "remote-change": "⇣",
    review: "⇕",
  };
  const warning = presentation.activity === "blocked" || presentation.activity === "retry";
  const color = warning ? "warning" : extensionColor(key, value);
  const body = bodyTheme.fg(warning ? "warning" : "muted", bodies[presentation.activity]);
  return icon ? `${theme.fg(color, icon)} ${body}` : body;
}

function extensionStatusIcon(
  key: string,
  leadingIcon: string | undefined,
  configuredIcons: Record<string, string>,
  extensionStatusIconAliases: ExtensionStatusIconAliasMap,
) {
  if (Object.hasOwn(configuredIcons, key)) return configuredIcons[key];
  const namespaceIcon = configuredNamespaceIcon(key, configuredIcons);
  if (namespaceIcon !== undefined) return namespaceIcon;
  const compatibleKey = Object.hasOwn(COMPATIBLE_STATUS_ICON_KEYS, key) ? COMPATIBLE_STATUS_ICON_KEYS[key] : undefined;
  if (compatibleKey && Object.hasOwn(configuredIcons, compatibleKey)) {
    return configuredIcons[compatibleKey];
  }
  for (const alias of extensionStatusAliasesForKey(key, extensionStatusIconAliases)) {
    if (Object.hasOwn(configuredIcons, alias)) return configuredIcons[alias];
  }
  return (
    leadingIcon ?? (Object.hasOwn(DEFAULT_EXTENSION_STATUS_ICONS, key) ? DEFAULT_EXTENSION_STATUS_ICONS[key] : "🔌")
  );
}

function configuredNamespaceIcon(key: string, configuredIcons: Readonly<Record<string, string>>): string | undefined {
  let match: { baseLength: number; icon: string } | undefined;
  for (const [selector, icon] of Object.entries(configuredIcons)) {
    if (!selector.endsWith(":*")) continue;
    const base = selector.slice(0, -2);
    if (!base || !key.startsWith(`${base}:`)) continue;
    if (!match || base.length > match.baseLength) match = { baseLength: base.length, icon };
  }
  return match?.icon;
}

function extensionStatusAliasesForKey(
  key: string,
  extensionStatusIconAliases: ExtensionStatusIconAliasMap,
): readonly string[] {
  for (const [statusBase, aliases] of extensionStatusIconAliases) {
    if (statusKeyMatchesStatusBase(key, statusBase)) return aliases;
  }
  return [];
}

function statusKeyMatchesStatusBase(key: string, statusBase: string): boolean {
  return key === statusBase || key.startsWith(`${statusBase}:`) || key.startsWith(`${statusBase}/`);
}

export function wrapExtensionStatusline(
  status: string,
  width: number,
  block?: (text: string, framed?: boolean) => string,
): string[] {
  if (!status || width <= 0) return [];
  const available = block ? width - visibleWidth(block("")) : width;
  const framed = available >= 2;
  const contentWidth = framed ? available : width;
  const lines = wrapTextWithAnsi(status, contentWidth).map((line) =>
    visibleWidth(line) > contentWidth ? truncateToWidth(line, contentWidth, "") : line,
  );
  if (!block) return lines;
  return lines.filter((line) => sanitizeTerminalText(line).trim()).map((line) => block(line, framed));
}

function formatDuplicateExtensionStatus(runtime: ExtensionStatusRuntime, theme: Theme): string[] {
  if (runtime.duplicateExtensions.length === 0) return [];
  const names = runtime.duplicateExtensions.slice(0, 2).join(", ");
  const suffix = runtime.duplicateExtensions.length > 2 ? ` +${runtime.duplicateExtensions.length - 2}` : "";
  return [`${theme.fg("warning", "⚠️")} ${theme.fg("warning", `dup ${names}${suffix}`)}`];
}

export function splitExtensionStatusIcon(value: string): { icon?: string; text: string } {
  const trimmed = value.trim();
  const [firstToken, ...restTokens] = trimmed.split(/\s+/);
  if (firstToken && isEmojiOnlyToken(firstToken)) {
    return { icon: firstToken, text: restTokens.join(" ") };
  }
  return { text: trimmed };
}

function isEmojiOnlyToken(value: string): boolean {
  return /^(?=.*(?:\p{Extended_Pictographic}|\p{Regional_Indicator}|[0-9#*]\ufe0f?\u20e3))(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}|\u200d|\ufe0f|[0-9#*]\ufe0f?\u20e3)+$/u.test(
    value,
  );
}

export function extensionColor(key: string, value: string): ThemeColor {
  const normalized = `${key} ${value}`.toLowerCase();
  if (/missing|error|fail|conflict|duplicate|unavailable/.test(normalized)) return "warning";
  if (normalized.includes("codex")) return "accent";
  if (/ready|active|running|enabled|awake|ok/.test(normalized)) return "success";
  return "muted";
}

export function stripExtensionStatusPrefix(key: string, value: string): string {
  return value.trim().replace(new RegExp(`^${escapeRegExp(key)}\\s*:\\s*`, "iu"), "");
}

export function simplifyExtensionStatusText(value: string): string {
  return value
    .trim()
    .replace(/\bready\b/giu, "✓")
    .replace(/\bmissing\b/giu, "✗")
    .replace(/,\s*/g, " ")
    .replace(/\s+\([^)]*\)\s*$/, "")
    .replace(/\s+/g, " ");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface InstalledExtensionPackage {
  packageName: string;
  source: string;
  identity: string;
}

export function readInstalledExtensionPackages(cwd: string): InstalledExtensionPackage[] {
  const packages: InstalledExtensionPackage[] = [];
  const settingsFiles = extensionSettingsFiles(cwd);

  for (const settingsFile of settingsFiles) {
    const baseDirectory = dirname(settingsFile);
    for (const rawSource of readPackageSources(settingsFile)) {
      const source = rawSource.trim();
      if (!source) continue;
      const packageName = packageNameForSource(source, baseDirectory);
      if (!packageName) continue;
      packages.push({ packageName, source, identity: sourceIdentity(source, baseDirectory) });
    }
  }

  return packages;
}

function extensionSettingsFiles(cwd: string): string[] {
  return [join(getAgentDir(), "settings.json"), join(cwd, ".pi", "settings.json")].filter((file) => existsSync(file));
}

export function findDuplicateExtensions(installedPackages: readonly InstalledExtensionPackage[]): string[] {
  const sourcesByPackage = new Map<string, Set<string>>();

  for (const extensionPackage of installedPackages) {
    const sources = sourcesByPackage.get(extensionPackage.packageName) ?? new Set<string>();
    sources.add(extensionPackage.identity);
    sourcesByPackage.set(extensionPackage.packageName, sources);
  }

  return [...sourcesByPackage.entries()]
    .filter(([, sources]) => sources.size > 1)
    .map(([packageName]) => packageName.replace(/^@[^/]+\//, "").replace(/^pi-/, ""));
}

export function buildExtensionStatusIconAliases(
  installedPackages: readonly { packageName: string; source?: string }[],
): Map<string, string[]> {
  const packageAliasesByStatusBase = new Map<string, Map<string, string[]>>();

  for (const extensionPackage of installedPackages) {
    const candidate = extensionStatusIconAliasCandidate(extensionPackage.packageName, extensionPackage.source);
    if (!candidate) continue;
    const aliasesByPackage = packageAliasesByStatusBase.get(candidate.statusBase) ?? new Map<string, string[]>();
    const existingAliases = aliasesByPackage.get(extensionPackage.packageName) ?? [];
    aliasesByPackage.set(extensionPackage.packageName, uniqueStrings([...existingAliases, ...candidate.aliases]));
    packageAliasesByStatusBase.set(candidate.statusBase, aliasesByPackage);
  }

  const aliases = new Map<string, string[]>();
  for (const [statusBase, aliasesByPackage] of packageAliasesByStatusBase) {
    if (aliasesByPackage.size === 1) aliases.set(statusBase, [...aliasesByPackage.values()][0] ?? []);
  }
  return aliases;
}

function extensionStatusIconAliasCandidate(
  packageName: string,
  source?: string,
): { statusBase: string; aliases: string[] } | undefined {
  const packageBase = packageBaseName(packageName);
  const statusBase = statusBaseFromPackageBase(packageBase);
  if (!statusBase) return undefined;

  const sourceAliases = source?.startsWith("npm:") ? [source, `npm:${npmPackageName(source)}`] : [];
  return {
    statusBase,
    aliases: uniqueStrings([...sourceAliases, packageName, packageBase, statusBase]),
  };
}

function packageBaseName(packageName: string): string {
  const slashIndex = packageName.lastIndexOf("/");
  return slashIndex === -1 ? packageName : packageName.slice(slashIndex + 1);
}

function statusBaseFromPackageBase(packageBase: string): string {
  return packageBase.startsWith("pi-") && packageBase.length > "pi-".length
    ? packageBase.slice("pi-".length)
    : packageBase;
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

function readPackageSources(settingsFile: string): string[] {
  try {
    const settings = JSON.parse(readFileSync(settingsFile, "utf8")) as { packages?: unknown[] };
    return (settings.packages ?? [])
      .map((entry) => {
        if (typeof entry === "string") return entry;
        if (entry && typeof entry === "object" && typeof (entry as { source?: unknown }).source === "string") {
          return (entry as { source: string }).source;
        }
        return undefined;
      })
      .filter((source): source is string => source !== undefined);
  } catch {
    return [];
  }
}

function packageNameForSource(source: string, baseDirectory: string): string | undefined {
  if (source.startsWith("npm:")) return npmPackageName(source);
  const packageJson = join(resolveSourcePath(source, baseDirectory), "package.json");
  try {
    const packageData = JSON.parse(readFileSync(packageJson, "utf8")) as { name?: unknown };
    return typeof packageData.name === "string" ? packageData.name : undefined;
  } catch {
    return undefined;
  }
}

export function npmPackageName(source: string): string {
  const spec = source.slice("npm:".length);
  if (spec.startsWith("@")) return spec.split("@").slice(0, 2).join("@");
  return spec.split("@")[0] ?? spec;
}

function sourceIdentity(source: string, baseDirectory: string): string {
  if (source.startsWith("npm:")) return `npm:${npmPackageName(source)}`;
  return resolveSourcePath(source, baseDirectory);
}

function resolveSourcePath(source: string, baseDirectory: string): string {
  return isAbsolute(source) ? source : resolve(baseDirectory, source);
}
