#!/usr/bin/env node

import { readFile } from "node:fs/promises";
import { parse } from "smol-toml";
import { formatDisplayValue, formatError } from "./script-support.mjs";

async function validateEditor(parsed) {
  let normalizeConfig;
  try {
    ({ normalizeConfig } = await import("../../../dist/validate-config.mjs"));
  } catch (error) {
    if (error?.code !== "ERR_MODULE_NOT_FOUND") throw error;
    console.warn("Editor field validation unavailable: use a built pi-starship package with Pi dependencies.");
    return;
  }
  for (const { path, message } of normalizeConfig(parsed).diagnostics) {
    if (path === "editor" || path.startsWith("editor.")) {
      console.warn(`Warning: ${formatError(path)}: ${formatError(message)}`);
    }
  }
}

const [filePath, ...extraArguments] = process.argv.slice(2);

if (!filePath || extraArguments.length > 0) {
  console.error("Usage: node scripts/validate.mjs <absolute-pi-starship.toml-path>");
  process.exitCode = 2;
} else {
  let document;
  try {
    document = await readFile(filePath, "utf8");
  } catch (error) {
    console.error(`Unable to read ${formatDisplayValue(filePath)}: ${formatError(error)}`);
    process.exitCode = 1;
  }

  if (document !== undefined) {
    let parsed;
    try {
      parsed = parse(document);
    } catch (error) {
      console.error(`Invalid TOML in ${formatDisplayValue(filePath)}: ${formatError(error)}`);
      process.exitCode = 1;
    }
    if (parsed) {
      console.log(`Valid TOML: ${formatDisplayValue(filePath)}`);
      if (Object.hasOwn(parsed, "editor")) {
        try {
          await validateEditor(parsed);
        } catch (error) {
          console.error(`Unable to validate editor fields: ${formatError(error)}`);
          process.exitCode = 1;
        }
      }
    }
  }
}
