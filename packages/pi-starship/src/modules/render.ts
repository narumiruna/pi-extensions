import { sanitizeTerminalText } from "@narumitw/pi-tui-kit/terminal-text";
import { activePalette, type ModuleConfig, type StarshipConfig } from "../config.js";
import { resolveFillLayout } from "../format/fill-layout.js";
import { type FormatValue, formatVariables, parseFormat, renderFormat } from "../format/formatter.js";
import {
  type ColorPalette,
  isFillChunk,
  type LayoutChunk,
  renderChunksToAnsi,
  type StyledChunk,
} from "../format/style.js";
import { sanitizeFormatText } from "../format/terminal-safety.js";
import type { ThemeColors } from "../format/theme-colors.js";
import { extensionStatusKey, referencesModule } from "../root-references.js";
import { MODULE_DEFINITIONS, MODULE_NAMES, type ModuleName } from "./catalog.js";
import { directoryAlternateFormat } from "./directory.js";
import { resolveStyleRule } from "./style-rules.js";
import type {
  ModuleDefinition,
  ModuleOptionValue,
  ModuleStyleContext,
  ModuleValueContext,
  RenderedStatusline,
  StarshipRuntimeSnapshot,
} from "./types.js";

export function renderStatusline(
  config: StarshipConfig,
  runtime: StarshipRuntimeSnapshot,
  width = 80,
  trueColor = true,
  themeColors?: ThemeColors,
): RenderedStatusline<ModuleName> {
  const palette = activePalette(config);
  const explicitModules = formatVariables(config.formatAst);
  const statusReferences = new Map(
    [...explicitModules].flatMap((reference) => {
      const key = extensionStatusKey(reference);
      return key === undefined ? [] : [[reference, key] as const];
    }),
  );
  const selectedKeys = new Set(statusReferences.values());
  const statusChunks = new Map<string, StyledChunk[]>();
  const modules = {} as Record<ModuleName, StyledChunk[]>;
  const layoutModules = {} as Record<ModuleName, LayoutChunk[]>;
  for (const name of MODULE_NAMES) {
    modules[name] = [];
    layoutModules[name] = [];
  }
  for (const definition of MODULE_DEFINITIONS) {
    const name = definition.name;
    const module = config.modules[name];
    const context = valueContext(config, name, runtime, palette);
    if (name === "extension_status" && statusReferences.size > 0) {
      const statuses = context.runtime.extensionStatuses;
      for (const [reference, key] of statusReferences) {
        const value = statuses.get(key);
        const selected = new Map(value === undefined ? [] : [[key, value]]);
        statusChunks.set(
          reference,
          renderDefinition(
            definition,
            module,
            { ...context, runtime: { ...context.runtime, extensionStatuses: selected } },
            runtime,
          ) ?? [],
        );
      }
      context.runtime = {
        ...context.runtime,
        extensionStatuses: new Map([...statuses].filter(([key]) => !selectedKeys.has(key))),
      };
    }
    const rendered = renderDefinition(definition, module, context, runtime);
    if (!rendered) continue;
    modules[name] = rendered;
    layoutModules[name] =
      definition.layout === "fill" && !module.disabled ? [{ type: "fill", pattern: rendered }] : rendered;
  }

  const all = MODULE_NAMES.flatMap((name) =>
    explicitModules.has(name) || config.modules[name].disabled ? [] : layoutModules[name],
  );
  const rootVariables: Record<string, FormatValue> = { all };
  for (const name of MODULE_NAMES) rootVariables[name] = layoutModules[name];
  for (const [reference, rendered] of statusChunks) rootVariables[reference] = rendered;
  if (statusReferences.size > 0) {
    // Inspection shows participating expansions once, not statuses absent from the layout.
    modules.extension_status = [...explicitModules].flatMap((reference) =>
      reference === "extension_status" || (reference === "all" && !explicitModules.has("extension_status"))
        ? modules.extension_status
        : (statusChunks.get(reference) ?? []),
    );
  }
  const layout = renderFormat(config.formatAst, { variables: rootVariables, palette });
  const chunks = resolveFillLayout(layout, width);
  return {
    ansi: renderChunksToAnsi(chunks, trueColor, themeColors),
    chunks,
    modules,
  };
}

function renderDefinition(
  definition: ModuleDefinition<ModuleName>,
  module: ModuleConfig,
  context: ModuleValueContext,
  runtime: StarshipRuntimeSnapshot,
): StyledChunk[] | undefined {
  const values = definition.values(context);
  if (!values) return undefined;
  const styleContext: ModuleStyleContext = {
    runtime,
    style: module.style,
    styles: module.styles,
    display: module.display,
    options: context.options,
  };
  const baseStyleVariables = definition.resolveStyleVariables
    ? definition.resolveStyleVariables(styleContext)
    : { style: module.style };
  if (!baseStyleVariables) return undefined;
  const ruleStyle = definition.styleRuleSelectors
    ? resolveStyleRule(module.styleRules, definition.styleRuleSelectors, styleContext)
    : undefined;
  const styleVariables = ruleStyle === undefined ? baseStyleVariables : { ...baseStyleVariables, style: ruleStyle };
  const contentValues: Record<string, FormatValue> = Object.fromEntries(
    definition.variables.flatMap((variable) => (Object.hasOwn(values, variable) ? [[variable, values[variable]]] : [])),
  );
  const alternate = definition.resolveFormat?.(context, values);
  return renderModule(
    alternate === undefined ? module : { ...module, formatAst: parseFormat(alternate) },
    contentValues,
    styleVariables,
    context.palette,
  );
}

function valueContext(
  config: StarshipConfig,
  name: ModuleName,
  runtime: StarshipRuntimeSnapshot,
  palette: ColorPalette,
): ModuleValueContext {
  return {
    runtime: runtimeForDisplay(name, runtime),
    palette,
    symbol: sanitizeFormatText(config.modules[name].symbol),
    styles: config.modules[name].styles,
    requestedVariables: formatVariables(config.modules[name].formatAst),
    options: Object.fromEntries(
      Object.entries(config.modules[name].options).map(([key, value]) => [key, sanitizeOption(value)]),
    ),
    extensionStatus: {
      ...config.extensionStatus,
      separator: sanitizeFormatText(config.extensionStatus.separator),
      icons: Object.fromEntries(
        Object.entries(config.extensionStatus.icons).map(([key, value]) => [key, sanitizeFormatText(value)]),
      ),
    },
  };
}

function sanitizeOption(value: ModuleOptionValue): ModuleOptionValue {
  if (typeof value === "string") return sanitizeTerminalText(value);
  if (Array.isArray(value)) return value.map((item) => sanitizeOption(item as ModuleOptionValue)) as ModuleOptionValue;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, sanitizeOption(item)]),
    ) as ModuleOptionValue;
  }
  return value;
}

// Shallow presentation copies retain keys used for aliases and status policies.
function sanitizeFields<T extends object>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, typeof item === "string" ? sanitizeTerminalText(item) : item]),
  ) as T;
}

function runtimeForDisplay(name: ModuleName, runtime: StarshipRuntimeSnapshot): StarshipRuntimeSnapshot {
  // Only modules that transform text need sanitized inputs before their value
  // function runs. Pass-through values are sanitized by the formatter, avoiding
  // a full snapshot copy and preserving raw model/provider alias identities.
  switch (name) {
    case "directory":
      return {
        ...runtime,
        ...sanitizeFields({ cwd: runtime.cwd, homeDir: runtime.homeDir, gitRoot: runtime.gitRoot }),
      };
    case "git_branch":
      return {
        ...runtime,
        gitBranch: runtime.gitBranch === null ? null : sanitizeTerminalText(runtime.gitBranch),
        gitBranchDetails: runtime.gitBranchDetails ? sanitizeFields(runtime.gitBranchDetails) : undefined,
      };
    case "git_commit":
      return { ...runtime, gitCommit: runtime.gitCommit ? sanitizeFields(runtime.gitCommit) : undefined };
    case "conda": {
      const values = runtime.workspace?.modules.conda;
      return values && runtime.workspace
        ? {
            ...runtime,
            workspace: {
              ...runtime.workspace,
              modules: { ...runtime.workspace.modules, conda: sanitizeFields(values) },
            },
          }
        : runtime;
    }
    case "extension_status":
      return {
        ...runtime,
        extensionStatuses: new Map(
          [...runtime.extensionStatuses].map(([key, value]) => [key, sanitizeTerminalText(value)]),
        ),
      };
    default:
      return runtime;
  }
}

function renderModule(
  module: ModuleConfig,
  values: Readonly<Record<string, FormatValue>>,
  styleVariables: Readonly<Record<string, string>>,
  palette: Readonly<Record<string, string>>,
): StyledChunk[] {
  if (module.disabled) return [];
  return renderFormat(module.formatAst, {
    variables: { symbol: module.symbol, ...values },
    styleVariables,
    palette,
  }).filter((chunk): chunk is StyledChunk => !isFillChunk(chunk));
}

export function reachableModuleRequirements(config: StarshipConfig): ReadonlyMap<ModuleName, ReadonlySet<string>> {
  const rootVariables = formatVariables(config.formatAst);
  const includeAll = rootVariables.has("all");
  const requirements = new Map<ModuleName, ReadonlySet<string>>();
  for (const definition of MODULE_DEFINITIONS) {
    if (config.modules[definition.name].disabled) continue;
    if (!includeAll && !referencesModule(rootVariables, definition.name)) continue;
    const variables = formatVariables(config.modules[definition.name].formatAst);
    if (definition.name === "directory") {
      const alternate = directoryAlternateFormat(config.modules.directory.options, config.modules.directory.styles);
      if (alternate) {
        for (const variable of formatVariables(parseFormat(alternate))) variables.add(variable);
      }
    }
    requirements.set(definition.name, variables);
  }
  return requirements;
}
