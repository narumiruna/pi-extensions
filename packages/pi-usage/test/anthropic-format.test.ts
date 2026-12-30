import assert from "node:assert/strict";
import { test } from "vitest";
import { formatUsageReport, formatUsageStatusline, formatUsageStatuslineWithCountdown } from "../src/format.js";
import { normalizeAnthropicUsagePayload } from "../src/providers/anthropic.js";

const extra = { is_enabled: true, currency: "USD", decimal_places: 2, used_credits: 8000, monthly_limit: 10000 };

test("Claude extra usage displays spend, monthly limit, and remaining amount without subscription windows", () => {
  const report = normalizeAnthropicUsagePayload({ extra_usage: extra }, 1);
  const formatted = formatUsageReport(report, "current");
  assert.match(formatted, /Claude Extra Usage · Current/);
  assert.match(formatted, /Used this month:\s+\$80\.00/);
  assert.match(formatted, /Monthly limit:\s+\$100\.00/);
  assert.match(formatted, /Remaining:\s+\$20\.00/);
  assert.equal(formatUsageStatusline(report), "anthropic $20.00 left");
  assert.deepEqual(formatUsageStatuslineWithCountdown(report), { value: "anthropic $20.00 left", hasCountdown: false });
  assert.doesNotMatch(formatted, /5h|weekly|resets|80%|8000/);
  assert.match(formatUsageReport(report, "configured"), /Configured/);
});

for (const [currency, scale, remaining] of [
  ["EUR", 2, "EUR 20.00"],
  ["JPY", 0, "JPY 2000"],
  ["KWD", 3, "KWD 2.000"],
] as const) {
  test(`Claude extra usage retains ${currency} and explicit scale ${scale}`, () => {
    const report = normalizeAnthropicUsagePayload({ extra_usage: { ...extra, currency, decimal_places: scale } }, 1);
    assert.equal(formatUsageStatusline(report), `anthropic ${remaining} left`);
    assert.ok(formatUsageReport(report, "current").includes(remaining));
  });
}

for (const payload of [
  {},
  { extra_usage: null },
  { extra_usage: { is_enabled: false } },
  { extra_usage: { ...extra, monthly_limit: undefined } },
]) {
  test(`unavailable or disabled Claude allowance has no fabricated status: ${JSON.stringify(payload)}`, () => {
    const report = normalizeAnthropicUsagePayload(payload, 1);
    assert.equal(formatUsageStatusline(report), undefined);
    assert.doesNotMatch(formatUsageReport(report, "current"), /Remaining:\s+\$0\.00/);
  });
}

for (const used of [10000, 10001]) {
  test(`exhausted or exceeded Claude limit ${used} shows zero remaining and real spend`, () => {
    const report = normalizeAnthropicUsagePayload({ extra_usage: { ...extra, used_credits: used } }, 1);
    assert.equal(formatUsageStatusline(report), "anthropic $0.00 left");
    assert.match(formatUsageReport(report, "current"), used === 10000 ? /\$100\.00/ : /\$100\.01/);
  });
}

test("fractional minor units remain exact through detail and compact display", () => {
  const report = normalizeAnthropicUsagePayload(
    { extra_usage: { ...extra, used_credits: 0.1, monthly_limit: 0.3 } },
    1,
  );
  assert.equal(formatUsageStatusline(report), "anthropic $0.002 left");
  assert.match(formatUsageReport(report, "current"), /Used this month:\s+\$0\.001/);
});

test.each([
  { currency: "USD\u001b[31m", value: "20.00\u001b[2J" },
  { currency: "USD\n", value: "20.00" },
  { currency: "USD", value: "20.00\n" },
])("Claude monetary display refuses terminal controls without mutating the raw report: %j", ({ currency, value }) => {
  const report = normalizeAnthropicUsagePayload({ extra_usage: extra }, 1);
  const remaining = report.metrics.find((metric) => metric.id === "extra-usage-remaining");
  assert.ok(remaining);
  remaining.currency = currency;
  remaining.value = value;
  const raw = structuredClone(report);
  assert.equal(formatUsageStatusline(report), undefined);
  assert.equal(formatUsageReport(report, "current").includes("\u001b"), false);
  assert.equal(formatUsageReport(report, "current").includes("Remaining:"), false);
  assert.deepEqual(report, raw);
});

test("Claude plan windows display compact Codex-style status and detailed limits", () => {
  const report = normalizeAnthropicUsagePayload(
    {
      five_hour: { utilization: 15, resets_at: "1970-01-01T03:00:00Z" },
      seven_day: { utilization: 2, resets_at: "1970-01-05T04:00:00Z" },
      extra_usage: extra,
    },
    1,
    { planLimits: true, extraUsage: false },
  );
  const formatted = formatUsageReport(report, "current");
  assert.match(formatted, /^Claude Usage · Current/);
  assert.match(formatted, /5h limit:\s+\[█{17}░{3}\] 85% left \(resets /);
  assert.match(formatted, /Weekly limit:\s+\[█{20}\] 98% left \(resets /);
  assert.doesNotMatch(formatted, /Remaining:|\$/);
  assert.deepEqual(formatUsageStatuslineWithCountdown(report, undefined, 7_020_000), {
    value: "claude 85% ↻ 1h3m · 98% ↻ 4d2h",
    hasCountdown: true,
  });
  assert.equal(formatUsageStatusline(report, undefined, 20_000_000), "claude 5h:85% · 98% ↻ 3d22h");
  assert.equal(formatUsageStatusline(report, undefined, 7_020_000, true, "used"), "claude 15% ↻ 1h3m · 2% ↻ 4d2h");
  assert.deepEqual(formatUsageStatuslineWithCountdown(report, undefined, 7_020_000, false), {
    value: "claude 5h:85% · wk:98%",
    hasCountdown: false,
  });
});

test("Claude plan windows honor custom statusline templates", () => {
  const report = normalizeAnthropicUsagePayload(
    { five_hour: { utilization: 15, resets_at: "1970-01-01T03:00:00Z" }, seven_day: { utilization: 2 } },
    1,
    { planLimits: true, extraUsage: false },
  );
  const display = {
    template: "[{windows}] {provider}",
    window: "{window} {value}",
    countdown: "{window}:{value} ({reset})",
    separator: " / ",
  };
  assert.equal(
    formatUsageStatusline(report, undefined, 7_020_000, true, "remaining", display),
    "[5h:85% (1h3m) / wk 98%] claude",
  );
});

test("Claude plan windows take statusline precedence over extra-usage allowance", () => {
  const report = normalizeAnthropicUsagePayload({ five_hour: { utilization: 40 }, extra_usage: extra }, 1, {
    planLimits: true,
    extraUsage: true,
  });
  assert.equal(formatUsageStatusline(report), "claude 5h:60%");
  const formatted = formatUsageReport(report, "current");
  assert.match(formatted, /5h limit:\s+.*60% left/);
  assert.match(formatted, /Remaining:\s+\$20\.00/);
});
