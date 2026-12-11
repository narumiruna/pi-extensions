import { CustomEditor, type ExtensionContext, type ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { getCapabilities, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { activePalette, type EditorBorderConfig, type StarshipConfig } from "./config.js";
import { resolveFillLayout } from "./format/fill-layout.js";
import { parseFormat, renderFormat } from "./format/formatter.js";
import { type ColorPalette, isFillChunk, parseStyle, renderChunksToAnsi } from "./format/style.js";
import { isSingleLineText, sanitizeFormatText } from "./format/terminal-safety.js";
import type { ThemeColors } from "./format/theme-colors.js";

const DEFAULT_FORMAT = parseFormat("$fill");
const WORKING_PROBE_WIDTH = 4096;

type WorkingIndicator = Parameters<CustomEditor["setWorkingStatusIndicator"]>[0];
type EditorFactory = NonNullable<ReturnType<ExtensionUIContext["getEditorComponent"]>>;

export function renderEditorBorder(
  border: EditorBorderConfig,
  width: number,
  options: {
    palette: ColorPalette;
    trueColor: boolean;
    themeColors: ThemeColors;
    nativeColor: (text: string) => string;
    working?: string;
  },
): string | undefined {
  if (width <= 0) return undefined;
  const { palette, nativeColor, trueColor, themeColors } = options;
  const working = options.working === undefined ? undefined : sanitizeFormatText(options.working).trim();
  const ast = working === undefined ? (border.format?.ast ?? DEFAULT_FORMAT) : border.workingFormat?.ast;
  if (!ast || (working !== undefined && (!isSingleLineText(working) || visibleWidth(working) === 0))) return undefined;
  const style = border.style === undefined ? undefined : (parseStyle(border.style, palette) ?? {});
  const layout = renderFormat(ast, {
    palette,
    styleVariables: { style: border.style },
    variables: {
      fill: [{ type: "fill", pattern: [{ text: border.symbol ?? "─", style, styleUncolored: nativeColor }] }],
      working,
    },
  });
  if (
    working !== undefined &&
    !layout.some((chunk) => !isFillChunk(chunk) && chunk.text === working && !chunk.style?.hidden)
  )
    return undefined;
  const line = renderChunksToAnsi(resolveFillLayout(layout, width), trueColor, themeColors);
  const cells = visibleWidth(line);
  if (cells > width) return undefined;
  return line + " ".repeat(width - cells);
}

class StarshipBorderEditor extends CustomEditor {
  static supported(): boolean {
    return (
      typeof Reflect.get(CustomEditor.prototype, "renderTopBorder") === "function" &&
      typeof Reflect.get(CustomEditor.prototype, "renderBottomBorder") === "function" &&
      typeof CustomEditor.prototype.setWorkingStatusIndicator === "function"
    );
  }

  private indicator: WorkingIndicator;

  constructor(
    tui: ConstructorParameters<typeof CustomEditor>[0],
    theme: ConstructorParameters<typeof CustomEditor>[1],
    keys: ConstructorParameters<typeof CustomEditor>[2],
    private readonly getConfig: () => StarshipConfig,
    private readonly getThemeColors: () => ThemeColors,
  ) {
    super(tui, theme, keys, { embedWorkingStatus: true });
  }

  override setWorkingStatusIndicator(indicator: WorkingIndicator) {
    super.setWorkingStatusIndicator(indicator);
    this.indicator = indicator;
  }

  protected override renderTopBorder(width: number, hiddenLineCount: number): string {
    const config = this.getConfig();
    const border = config.editor?.top;
    if (border && width > 0 && hiddenLineCount === 0) {
      if (!this.indicator) {
        const rendered = this.renderBorder(config, border, width);
        if (rendered !== undefined) return rendered;
      } else if (
        border.workingFormat &&
        this.indicator.kind === "working" &&
        typeof this.indicator.renderInBorder === "function"
      ) {
        const fragment = this.indicator.renderInBorder(Math.max(WORKING_PROBE_WIDTH, width + 1));
        const rendered = this.renderBorder(config, border, width, stripTerminalSequences(fragment));
        if (rendered !== undefined) return rendered;
      }
    }
    return super.renderTopBorder(width, hiddenLineCount);
  }

  protected override renderBottomBorder(width: number, hiddenLineCount: number): string {
    const config = this.getConfig();
    const border = config.editor?.bottom;
    if (border && hiddenLineCount === 0) {
      const rendered = this.renderBorder(config, border, width);
      if (rendered !== undefined) return rendered;
    }
    return super.renderBottomBorder(width, hiddenLineCount);
  }

  private renderBorder(config: StarshipConfig, border: EditorBorderConfig, width: number, working?: string) {
    return renderEditorBorder(border, width, {
      palette: activePalette(config),
      trueColor: getCapabilities().trueColor,
      themeColors: this.getThemeColors(),
      nativeColor: (text) => this.borderColor(text),
      working,
    });
  }
}

interface EditorOwner {
  ui: ExtensionUIContext;
  factory: EditorFactory;
  config: StarshipConfig;
  requestRender?: () => void;
}

export function createEditorBorders() {
  let owner: EditorOwner | undefined;
  let superseded = false;
  let lastWarning: string | undefined;

  const release = () => {
    if (owner && owner.ui.getEditorComponent() === owner.factory) owner.ui.setEditorComponent(undefined);
    owner = undefined;
  };
  const warn = (ui: ExtensionUIContext, reason: string) => {
    if (lastWarning === reason) return;
    ui.notify(`pi-starship editor borders are inactive: ${reason}`, "warning");
    lastWarning = reason;
  };

  return {
    sync(ctx: ExtensionContext, config: StarshipConfig) {
      if (owner && owner.ui.getEditorComponent() !== owner.factory) {
        superseded = true;
        owner = undefined;
      }
      if (ctx.mode !== "tui" || !config.editor) {
        release();
        lastWarning = undefined;
        return;
      }
      const { ui } = ctx;
      if (owner) {
        owner.config = config;
        owner.requestRender?.();
        return;
      }
      if (
        typeof ui.getEditorComponent !== "function" ||
        typeof ui.setEditorComponent !== "function" ||
        !StarshipBorderEditor.supported()
      ) {
        warn(ui, "this Pi version does not support the required editor hooks.");
        return;
      }
      if (superseded || ui.getEditorComponent() !== undefined) {
        warn(ui, "another extension controls the main editor.");
        return;
      }
      const next: EditorOwner = {
        ui,
        config,
        factory(tui, theme, keys) {
          next.requestRender = () => tui.requestRender();
          const editor = new StarshipBorderEditor(
            tui,
            theme,
            keys,
            () => next.config,
            () => ui.theme.colors,
          );
          for (const entry of ctx.sessionManager.buildContextEntries()) {
            if (entry.type !== "message" || entry.message.role !== "user") continue;
            const { content } = entry.message;
            editor.addToHistory(
              typeof content === "string"
                ? content
                : content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join(""),
            );
          }
          return editor;
        },
      };
      try {
        ui.setEditorComponent(next.factory);
      } finally {
        if (ui.getEditorComponent() === next.factory) owner = next;
      }
      lastWarning = undefined;
    },
    dispose() {
      release();
      superseded = false;
      lastWarning = undefined;
    },
  };
}
