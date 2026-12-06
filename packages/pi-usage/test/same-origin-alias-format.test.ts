import assert from "node:assert/strict";
import { test } from "vitest";
import { formatProviderStates, formatUsageReport, formatUsageStatusline } from "../src/format.js";
import type { ProviderUsageState, UsageReport } from "../src/types.js";

function sampleReport(providerId: string, providerName: string): UsageReport {
  return {
    providerId,
    providerName,
    capturedAt: 1_000,
    source: "synthetic-report",
    semantics: { kind: "api-key", label: "Account usage" },
    accountLabel: "Team account",
    buckets: [],
    metrics: [],
  };
}

for (const [providerId, providerName, aliasName, title] of [
  ["anthropic", "Anthropic", "Team Claude", "Claude Extra Usage"],
  ["baseten", "Baseten", "Team Baseten", "Baseten Model APIs Spend"],
  ["deepseek", "DeepSeek", "Team DeepSeek", "DeepSeek API Balance"],
  ["fireworks", "Fireworks", "Team Fireworks", "Fireworks API Spend"],
  ["vercel-ai-gateway", "Vercel AI Gateway", "Team Gateway", "Vercel AI Gateway Credits"],
] as const) {
  test(`${providerId} ready states distinguish the alias without changing the adapter report`, () => {
    const report = sampleReport(providerId, providerName);
    const builtin: ProviderUsageState = {
      providerId,
      identityProviderId: providerId,
      providerName,
      displayState: "configured",
      status: "ready",
      report,
    };
    const alias: ProviderUsageState = {
      ...builtin,
      identityProviderId: `team-${providerId}`,
      providerName: aliasName,
      displayState: "current",
    };
    const configured = formatUsageReport(report, "configured");
    const current = formatUsageReport({ ...report, providerName: aliasName }, "current");
    assert.equal(configured.split("\n", 1)[0], `${title} · Configured`);
    assert.equal(current.split("\n", 1)[0], `${title} · Current`);
    assert.equal(formatProviderStates([builtin, alias]), `${configured}\n\n${aliasName} — ${current}`);
    assert.equal(formatProviderStates([{ ...builtin, identityProviderId: undefined }]), configured);
    assert.equal(formatProviderStates([{ ...alias, displayState: "configured" }]), `${aliasName} — ${configured}`);
  });
}

test("an alias with a name-based title still shows its display name once", () => {
  const report = sampleReport("zai-coding-cn", "Secondary Account");
  const state: ProviderUsageState = {
    providerId: report.providerId,
    identityProviderId: "example-provider-team",
    providerName: report.providerName,
    displayState: "current",
    status: "ready",
    report,
  };
  const formatted = formatProviderStates([state]);
  assert.equal(formatted.split("\n", 1)[0], "Secondary Account Usage · Current");
  assert.equal(formatted, formatUsageReport(report, "current"));
});

for (const [providerId, prefix] of [
  ["minimax", "minimax"],
  ["minimax-cn", "minimax cn"],
] as const) {
  test(`${providerId} statusline selects the alias model's group with the adapter provider ID`, () => {
    const report = sampleReport(providerId, "Team MiniMax");
    report.buckets = [
      { id: "general:rolling", groupId: "general", label: "Rolling", unit: "percent", remaining: 33 },
      { id: "m3:rolling", groupId: "m3", label: "Rolling", unit: "percent", remaining: 91, modelKeys: ["MiniMax-M3"] },
    ];
    const model = { provider: "team-minimax", id: "MiniMax-M3", name: "MiniMax M3" };
    assert.equal(formatUsageStatusline(report), `${prefix} 5h:33%`);
    assert.equal(formatUsageStatusline(report, { ...model, provider: providerId }), `${prefix} 5h:91%`);
  });
}
