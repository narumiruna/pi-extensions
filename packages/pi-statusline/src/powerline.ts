import type { Theme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { ansiStyle } from "./ansi.js";
import { resolvePreset, SEGMENT_BLOCKS } from "./presets/index.js";
import type { BlockColors, PowerlinePreset } from "./presets/types.js";
import {
  LINE_BREAK_SEGMENT_NAME,
  type PalettePreset,
  type PowerlineBlockName,
  type RenderItem,
  type RenderSegment,
  type SegmentPalette,
  type SeparatorName,
  type StatuslineConfig,
} from "./types.js";

type PowerlineConfig = Pick<StatuslineConfig, "palettePreset" | "palette" | "density" | "separator"> &
  Partial<Pick<StatuslineConfig, "powerlineDecorations">>;

interface PowerlineBlock {
  baseBlock: PowerlineBlockName;
  colors: BlockColors;
  segments: RenderSegment[];
}

export function renderPowerlineStatusline(
  width: number,
  items: RenderItem[],
  config: PowerlineConfig,
  trueColor = true,
): string {
  if (items.length === 0 || width <= 0) return "";
  return splitLines(items)
    .map((segments) => fitPowerlineSegments(segments, width, config, trueColor))
    .join("\n");
}

function splitLines(items: RenderItem[]): RenderSegment[][] {
  const lines: RenderSegment[][] = [[]];
  for (const item of items) {
    if (item.name === LINE_BREAK_SEGMENT_NAME) lines.push([]);
    else lines.at(-1)?.push(item);
  }
  return lines;
}

const SEGMENT_RETENTION_PRIORITY: Readonly<Record<RenderSegment["name"], number>> = {
  context: 120,
  model: 110,
  branch: 100,
  tools: 90,
  cwd: 80,
  thinking: 70,
  cost: 60,
  provider: 50,
  cache: 45,
  tokens: 40,
  time: 30,
  turn: 20,
  brand: 10,
};

function fitPowerlineSegments(
  segments: readonly RenderSegment[],
  width: number,
  config: PowerlineConfig,
  trueColor: boolean,
): string {
  if (segments.length === 0) return "";
  const fitted = [...segments];
  while (fitted.length > 1) {
    const rendered = joinPowerlineSegments(fitted, config, trueColor);
    if (visibleWidth(rendered) <= width) return rendered;
    let removalIndex = 0;
    for (let index = 1; index < fitted.length; index += 1) {
      const candidate = fitted[index];
      const current = fitted[removalIndex];
      if (
        candidate &&
        current &&
        SEGMENT_RETENTION_PRIORITY[candidate.name] < SEGMENT_RETENTION_PRIORITY[current.name]
      ) {
        removalIndex = index;
      }
    }
    fitted.splice(removalIndex, 1);
  }
  const rendered = joinPowerlineSegments(fitted, config, trueColor);
  return visibleWidth(rendered) <= width ? rendered : "";
}

export function powerlineExtensionSeparator(
  _theme: Theme,
  palettePreset: PalettePreset = "tokyo-night",
  trueColor = true,
): string {
  return ansiStyle(" • ", { fg: resolvePreset(palettePreset).extensionSeparator }, trueColor);
}

function joinPowerlineSegments(segments: RenderSegment[], config: PowerlineConfig, trueColor: boolean): string {
  const preset = resolvePreset(config.palettePreset);
  const blocks = contiguousBlocks(segments, preset, config.palettePreset, config.palette);
  const separator = separatorText(config.separator, config.density === "cozy");
  return renderBlocks(
    blocks.map(({ colors, segments }) => ({ colors, text: segments.map(formatSegmentText).join(separator) })),
    config,
    trueColor,
  );
}

export function powerlineExtensionBlock(config: StatuslineConfig, trueColor: boolean) {
  if (config.extensionStatusStyle !== "inherit") return undefined;
  const first = config.segments.find((name) => name !== LINE_BREAK_SEGMENT_NAME);
  if (!first) return undefined;
  const colors =
    config.palettePreset === "custom"
      ? (config.palette[first] ?? {})
      : resolvePreset(config.palettePreset).blocks[SEGMENT_BLOCKS[first]];
  return (text: string, framed = true) =>
    framed ? renderBlocks([{ colors, text }], config, trueColor, true) : ansiStyle(text, colors, trueColor, true);
}

function renderBlocks(
  blocks: { colors: BlockColors; text: string }[],
  config: PowerlineConfig,
  trueColor: boolean,
  nested = false,
): string {
  const decorated = config.powerlineDecorations !== false;
  const cozy = config.density === "cozy";
  const leading = cozy ? "  " : " ";
  const trailing = cozy ? " " : "";
  let line = decorated ? ansiStyle("░▒▓", { fg: resolvePreset(config.palettePreset).lead }, trueColor) : "";
  for (const [index, { colors, text }] of blocks.entries()) {
    const previous = blocks[index - 1];
    if (decorated && previous) {
      line += ansiStyle("", { fg: previous.colors.bg, bg: colors.bg }, trueColor);
    }
    const prefix = decorated || !previous ? leading : separatorText(config.separator, cozy);
    const suffix = decorated || index === blocks.length - 1 ? trailing : "";
    const resetBeforePadding = nested && suffix && text.includes("\u001b[") ? "\u001b[0m" : "";
    line += ansiStyle(`${prefix}${text}${resetBeforePadding}${suffix}`, colors, trueColor, nested);
  }
  const lastBlock = blocks.at(-1);
  if (decorated && lastBlock) line += ansiStyle("", { fg: lastBlock.colors.bg }, trueColor);
  return line;
}

function contiguousBlocks(
  segments: RenderSegment[],
  preset: PowerlinePreset,
  palettePreset: PalettePreset,
  configuredPalette: SegmentPalette,
): PowerlineBlock[] {
  const blocks: PowerlineBlock[] = [];
  const usesConfiguredColors = palettePreset === "custom";
  for (const segment of segments) {
    const colors = usesConfiguredColors ? (configuredPalette[segment.name] ?? {}) : preset.blocks[segment.block];
    const previous = blocks.at(-1);
    const matchesPrevious =
      previous !== undefined &&
      (usesConfiguredColors ? colorsEqual(previous.colors, colors) : previous.baseBlock === segment.block);
    if (matchesPrevious) previous.segments.push(segment);
    else blocks.push({ baseBlock: segment.block, colors, segments: [segment] });
  }
  return blocks;
}

function colorsEqual(left: BlockColors, right: BlockColors): boolean {
  return left.fg === right.fg && left.bg === right.bg;
}

function formatSegmentText(segment: RenderSegment): string {
  return segment.emphasis ? `\u001b[1m${segment.text}\u001b[22m` : segment.text;
}

function separatorText(separator: SeparatorName, cozy: boolean): string {
  const padding = cozy ? "  " : " ";
  switch (separator) {
    case "dot":
      return `${padding}•${padding}`;
    case "bar":
      return `${padding}│${padding}`;
    case "powerline":
      return `${padding}${padding}`;
    case "round":
      return `${padding}❯${padding}`;
    case "none":
      return padding;
  }
}
