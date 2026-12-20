import { readFileSync } from "node:fs";

export function fixtureChangesetConfig() {
  const config = JSON.parse(readFileSync(".changeset/config.json", "utf8"));
  return { ...config, changelog: [import.meta.resolve(config.changelog), { repo: "fixture/project" }] };
}
