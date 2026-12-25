const SGR = new RegExp(`${String.fromCharCode(27)}\\[([0-9;:]*)m`, "gu");

function colorSequence(fg?: string, bg?: string): string {
  return fg || bg ? `\u001b[${[fg, bg].filter(Boolean).join(";")}m` : "";
}

function resetColors(parameters: string, fg?: string, bg?: string): string {
  const parts = parameters.split(";");
  let restoreFg = false;
  let restoreBg = false;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const code = Number(part.split(":", 1)[0]);
    if (code === 0) {
      restoreFg = true;
      restoreBg = true;
    } else if ((code >= 30 && code <= 39) || (code >= 90 && code <= 97)) {
      restoreFg = code === 39;
    } else if ((code >= 40 && code <= 49) || (code >= 100 && code <= 107)) {
      restoreBg = code === 49;
    }

    if ((code === 38 || code === 48 || code === 58) && !part.includes(":")) {
      const mode = Number(parts[i + 1]);
      if (mode === 2) i += 4;
      else if (mode === 5) i += 2;
    }
  }
  return colorSequence(restoreFg ? fg : undefined, restoreBg ? bg : undefined);
}

export function closeStatusStyle(text: string): string {
  return text.includes("\u001b[") && !text.endsWith("\u001b[0m") ? `${text}\u001b[0m` : text;
}

export function ansiStyle(
  text: string,
  colors: { fg?: string; bg?: string },
  trueColor = true,
  nested = false,
): string {
  const fg = colors.fg ? colorCode("38", colors.fg, trueColor) : undefined;
  const bg = colors.bg ? colorCode("48", colors.bg, trueColor) : undefined;
  const start = colorSequence(fg, bg);
  if (!start) return text;
  const body = nested ? text.replaceAll(SGR, (sgr, params) => sgr + resetColors(params, fg, bg)) : text;
  return `${start}${body}\u001b[0m`;
}

export function ansiFg(hex: string, text: string, trueColor = true): string {
  return ansiStyle(text, { fg: hex }, trueColor);
}

function colorCode(prefix: "38" | "48", hex: string, trueColor: boolean): string {
  const { red, green, blue } = hexToRgb(hex);
  return trueColor ? `${prefix};2;${red};${green};${blue}` : `${prefix};5;${rgbToAnsi256(red, green, blue)}`;
}

function rgbToAnsi256(red: number, green: number, blue: number): number {
  const channels = [red, green, blue].map((value) => Math.round((value / 255) * 5));
  return 16 + 36 * (channels[0] ?? 0) + 6 * (channels[1] ?? 0) + (channels[2] ?? 0);
}

function hexToRgb(hex: string): { red: number; green: number; blue: number } {
  const normalized = hex.replace(/^#/, "");
  return {
    red: Number.parseInt(normalized.slice(0, 2), 16),
    green: Number.parseInt(normalized.slice(2, 4), 16),
    blue: Number.parseInt(normalized.slice(4, 6), 16),
  };
}
