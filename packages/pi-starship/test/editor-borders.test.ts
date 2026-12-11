import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { indexedColor, rgbColor, stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { test } from "vitest";
import { activePalette, normalizeConfig, validateConfigDocument } from "../src/config.js";
import { renderEditorBorder } from "../src/editor-borders.js";
import { serializeEffectiveConfig } from "../src/effective-config.js";
import type { ThemeColors } from "../src/format/theme-colors.js";
import { createProfile, readProfile } from "../src/profile-store.js";

const path = "/tmp/pi-starship.toml";
const reference = "../skills/configure-pi-starship/references/configuration.md";
const themeColors = { accent: rgbColor(171, 205, 239), muted: indexedColor(242) } as ThemeColors;
const nativeColor = (text: string) => `\x1b[36m${text}\x1b[39m`;

function renderer(toml: string) {
  const loaded = validateConfigDocument(path, toml);
  assert.deepEqual(loaded.diagnostics, []);
  return (side: "top" | "bottom", width: number, working?: string, color = nativeColor) => {
    const border = loaded.config.editor?.[side];
    assert.ok(border);
    return renderEditorBorder(border, width, {
      palette: activePalette(loaded.config),
      nativeColor: color,
      trueColor: true,
      themeColors,
      working,
    });
  };
}

function documentExample(file: string) {
  const doc = readFileSync(new URL(file, import.meta.url), "utf8");
  const example = doc.match(/^```toml\n(\[editor\.top_border\]\n.*?)^```/msu)?.[1];
  assert.ok(example, `missing example in ${file}`);
  return example;
}

test("documented examples normalize identically and round-trip through profiles and effective TOML", () => {
  const example = documentExample(reference);
  assert.equal(documentExample("../README.md"), example);
  const before = validateConfigDocument(path, "");
  const directory = mkdtempSync(join(tmpdir(), "starship-border-config-"));
  try {
    const settingsPath = join(directory, "pi-starship.toml");
    const raw = `# Profile with original CRLF bytes\r\n${example.replaceAll("\n", "\r\n")}`;
    createProfile(settingsPath, "Border", raw);
    const profile = readProfile(settingsPath, "Border");
    assert.deepEqual(profile.rawBytes, Buffer.from(raw));
    const loaded = validateConfigDocument(settingsPath, profile.rawDocument ?? "");
    const { editor, ...footer } = loaded.config;
    assert.deepEqual(loaded.diagnostics, []);
    assert.deepEqual(footer, before.config);
    assert.equal(editor?.top?.workingFormat?.source, "$fill([ $working ](bold pi:accent))$fill");
    assert.equal(editor?.bottom?.style, "fg:pi:muted bg:236");
    const reparsed = validateConfigDocument(path, serializeEffectiveConfig(loaded.config));
    assert.deepEqual(reparsed.diagnostics, []);
    assert.deepEqual(reparsed.config.editor, editor);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("normalization keeps valid siblings and reports complete paths", () => {
  const { config, diagnostics } = normalizeConfig({
    format: "$all$working",
    editor: {
      left_border: {},
      top_border: { symbol: "中", style: "fg:pi:missing", format: "$fill", working_format: "$working$working" },
      bottom_border: { style: "none", working_format: "$working", extra: true, format: "$git_branch" },
    },
  });
  assert.deepEqual(config.editor?.top, {
    format: { source: "$fill", ast: [{ type: "variable", name: "fill" }] },
  });
  assert.deepEqual(config.editor?.bottom, { style: "none" });
  assert.deepEqual(
    new Set(diagnostics.map(({ path }) => path)),
    new Set([
      "format",
      "editor.left_border",
      "editor.top_border.style",
      "editor.top_border.symbol",
      "editor.top_border.working_format",
      "editor.bottom_border.working_format",
      "editor.bottom_border.extra",
      "editor.bottom_border.format",
    ]),
  );
});

test("empty or invalid tables leave the editor native; one valid side is independent", () => {
  for (const editor of [undefined, {}, { top_border: {}, bottom_border: { symbol: "👋" } }]) {
    assert.equal(normalizeConfig({ editor }).config.editor, undefined);
  }
  assert.equal(normalizeConfig({ editor: [] }).diagnostics[0]?.path, "editor");
  assert.equal(normalizeConfig({ editor: { bottom_border: false } }).diagnostics[0]?.path, "editor.bottom_border");
  assert.deepEqual(normalizeConfig({ editor: { bottom_border: { symbol: "e\u0301" } } }).config.editor, {
    bottom: { symbol: "e\u0301" },
  });
});

for (const [field, values] of Object.entries({
  symbol: ["", "..", "\u0301", "\n", "\x1b", "\x9b", "\udc00", "\t"],
  style: ["red\nblue", "\x1b[31m", "bad", "bg:pi:unknown"],
  format: [
    "$working",
    "$all",
    `\${extension_status.foo}`,
    "[text]($foo)",
    "[text](bad)",
    "[",
    "foo\rbar",
    "foo\u2028bar",
    "\x1b[0m",
  ],
  working_format: [
    "$fill",
    "[$fill]($working)",
    "$working($working)",
    "[$working](hidden)",
    "[$working]($style)",
    "$fill$working",
    "$working\n",
  ],
})) {
  test(`rejects invalid editor ${field} values without invalidating the opposite side`, () => {
    for (const value of values) {
      const top = field === "working_format" ? { style: "hidden", [field]: value } : { [field]: value };
      const { config, diagnostics } = normalizeConfig({ editor: { top_border: top, bottom_border: { symbol: "·" } } });
      assert.deepEqual(
        diagnostics.map(({ path }) => path),
        [`editor.top_border.${field}`],
        JSON.stringify(value),
      );
      assert.equal(config.editor?.top?.[field === "working_format" ? "workingFormat" : (field as "symbol")], undefined);
      assert.equal(config.editor?.bottom?.symbol, "·");
    }
  });
}

test("standalone validator uses the same border diagnostics and preserves TOML warning behavior", () => {
  const directory = mkdtempSync(join(tmpdir(), "starship-border-validator-"));
  try {
    const file = join(directory, "pi-starship.toml");
    writeFileSync(file, "[editor.top_border]\nworking_format = '$fill'\n");
    const script = fileURLToPath(new URL("../skills/configure-pi-starship/scripts/validate.mjs", import.meta.url));
    const result = spawnSync(process.execPath, [script, file], { encoding: "utf8" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Valid TOML/u);
    assert.match(result.stderr, /editor\.top_border\.working_format.*exactly one \$working/u);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("fills align using terminal cells at both widths, and reset foreground and background before editor input", () => {
  const render = renderer(`palette = 'demo'
[palettes.demo]
line = 'pi:muted'
[editor.top_border]
symbol = '·'
format = '$fill[ 中🙂 ](bold pi:accent)$fill'
[editor.bottom_border]
style = 'fg:line bg:236'
format = '$fill'
`);
  for (const [width, expected] of [
    [11, "··· 中🙂 ··"],
    [8, "· 中🙂 ·"],
  ] as const) {
    const top = render("top", width) ?? "";
    const bottom = render("bottom", width) ?? "";
    assert.equal(visibleWidth(top), width);
    assert.equal(visibleWidth(bottom), width);
    assert.equal(stripTerminalSequences(top), expected);
    assert.ok(top.includes("\x1b[39m\x1b[38;2;171;205;239m\x1b[1m 中🙂 \x1b[0m"));
    assert.equal(bottom, `\x1b[38;5;242m\x1b[48;5;236m${"─".repeat(width)}\x1b[0m`);
  }
  assert.equal(render("top", 1), undefined);
  assert.equal(render("top", 0), undefined);
  assert.equal(render("bottom", 0), undefined);
  assert.equal(visibleWidth(render("bottom", 1) ?? ""), 1);
});

test("explicit none does not inherit the native border color, including within a group", () => {
  const render = renderer(
    "[editor.top_border]\nstyle = 'none'\nformat = '[$fill](red)'\n[editor.bottom_border]\nformat = '[ $fill ]($style)'\n",
  );
  assert.equal(render("top", 4), "────");
  assert.equal(render("bottom", 4), " ── ");
  assert.equal(renderer("[editor.top_border]\nsymbol = '━'\n")("top", 3), nativeColor("━━━"));
});

test.each(["none", "fg:none bold", ""])("an explicit group style %j replaces only its native fill", (style) => {
  const render = renderer(`[editor.top_border]\nformat = '([$fill](${style}))$fill'\n`);
  assert.equal(render("top", 6), `───${nativeColor("───")}`);
});

test("working text is literal, is never truncated, and must be visible before conditionals can render", () => {
  const render = renderer("[editor.top_border]\nworking_format = '$fill([ $working ](pi:accent))$fill'\n");
  const working = "⠋ 中文🙂 [$fill](red)";
  const width = 25;
  const result = render("top", width, working) ?? "";
  assert.equal(visibleWidth(result), width);
  assert.equal(stripTerminalSequences(result), `─ ${working} ─`);
  for (const invisible of ["", "\u0301", "line\nnext"]) assert.equal(render("top", width, invisible), undefined);
  assert.equal(render("top", 1, working), undefined);
  assert.equal(render("top", 0, working), undefined);
  assert.equal(
    render("top", width, undefined, (text) => `\x1b[35m${text}\x1b[39m`),
    `\x1b[35m${"─".repeat(width)}\x1b[39m`,
  );
});
