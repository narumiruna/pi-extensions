import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Temporary versioning projects live outside the checkout. Resolve the formatter from the real config directory.
export function fixtureChangesetConfig() {
  const directory = path.resolve(".changeset");
  const config = JSON.parse(readFileSync(path.join(directory, "config.json"), "utf8"));
  return { ...config, changelog: pathToFileURL(path.resolve(directory, config.changelog)).href };
}
