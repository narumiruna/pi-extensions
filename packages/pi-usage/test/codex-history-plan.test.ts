import assert from "node:assert/strict";
import { test } from "vitest";
import { decodePlanHistory, periodDetails, periodLabel, planSummary } from "../src/codex-history-plan.js";

const five = {
  id: "five",
  plan_type: "plus",
  window_minutes: 300,
  starts_at: "2026-09-02T10:00:00Z",
  ends_at: "2026-09-02T15:00:00Z",
  accounting_complete: false,
  used_basis_points: 12500,
};
const weekly = {
  ...five,
  id: "week",
  window_minutes: 10080,
  starts_at: "2026-09-01T00:00:00Z",
  ends_at: "2026-09-08T00:00:00Z",
  accounting_complete: true,
  used_basis_points: null,
  breakdowns: null,
};
const snapshot = {
  data_as_of: "2026-09-02T12:00:00Z",
  coverage_start: "2026-09-01T02:00:00+02:00",
  coverage_complete: false,
  boundary_tolerance_seconds: 60,
  periods: [five, weekly],
};

test("plan history sorts each window independently and preserves zero, unknown and over-limit usage", () => {
  const olderFive = {
    ...five,
    id: "earlier",
    starts_at: "2026-09-02T05:00:00Z",
    ends_at: five.starts_at,
    used_basis_points: 0,
    accounting_complete: true,
  };
  const olderWeek = {
    ...weekly,
    id: "previous",
    starts_at: "2026-08-25T00:00:00Z",
    ends_at: weekly.starts_at,
    used_basis_points: 1234,
  };
  const report = decodePlanHistory({ ...snapshot, periods: [olderWeek, olderFive, weekly, five] });
  assert.equal(report.asOf, Date.parse(snapshot.data_as_of));
  assert.deepEqual(
    report.fiveHour.map((period) => periodLabel(report, period)),
    ["09-02 10:00–15:00 UTC  125% current incomplete", "09-02 05:00–10:00 UTC  0%"],
  );
  assert.deepEqual(
    report.weekly.map((period) => periodLabel(report, period)),
    ["09-01 00:00–09-08 00:00 UTC  unknown current", "08-25 00:00–09-01 00:00 UTC  12.34%"],
  );
  assert.deepEqual(planSummary(report), [
    "Usage as of 2026-09-02 12:00:00 UTC",
    "Available since 2026-09-01 00:00:00 UTC",
    "Coverage: incomplete. Some periods may be missing.",
    "Amounts and times are approximate. Recent usage may be delayed.",
  ]);
});

test("current uses the snapshot's inclusive start and exclusive end, with UTC dates across years", () => {
  const period = {
    ...five,
    starts_at: "2027-01-01T00:00:00.250+02:00",
    ends_at: "2027-01-01T05:00:00.250+02:00",
    accounting_complete: true,
  };
  for (const [data_as_of, active] of [
    ["2026-12-31T22:00:00.249Z", false],
    [period.starts_at, true],
    ["2027-01-01T03:00:00.249Z", true],
    [period.ends_at, false],
  ] as const) {
    const report = decodePlanHistory({ ...snapshot, data_as_of, periods: [period] });
    const item = report.fiveHour[0];
    assert.equal(periodLabel(report, item), `2026-12-31 22:00–2027-01-01 03:00 UTC  125%${active ? " current" : ""}`);
    const details = periodDetails(report, item);
    assert.ok(details.includes("Start: 2026-12-31 22:00:00.250 UTC"));
    assert.ok(details.includes("End: 2027-01-01 03:00:00.250 UTC"));
    assert.equal(details[0].includes("current"), active);
  }
});

test("missing snapshot time hides periods; complete and incomplete empty snapshots stay distinct", () => {
  for (const data_as_of of [undefined, null]) {
    const report = decodePlanHistory({ ...snapshot, data_as_of });
    assert.equal(report.asOf, undefined);
    assert.deepEqual(report.fiveHour, []);
    assert.deepEqual(report.weekly, []);
    assert.deepEqual(planSummary(report), ["No snapshot time reported. Plan periods cannot be shown."]);
  }
  for (const coverage_complete of [true, false]) {
    const report = decodePlanHistory({
      data_as_of: "1970-01-01T00:00:00Z",
      coverage_complete,
      approximate: false,
      periods: [],
    });
    assert.equal(report.coverageComplete, coverage_complete);
    assert.deepEqual(planSummary(report), [
      "Usage as of 1970-01-01 00:00:00 UTC",
      coverage_complete ? "Coverage: complete" : "Coverage: incomplete. Some periods may be missing.",
    ]);
  }
});

test("breakdown percentages use the full historical allowance, not each dimension's visible rows", () => {
  const breakdowns = [
    { dimension: "future_dimension", rows: [{ key: "hidden", basis_points: 500 }] },
    {
      dimension: "model",
      rows: [
        { key: "alpha", basis_points: 12500 },
        { key: "beta", basis_points: 0 },
      ],
    },
    { dimension: "surface", rows: [{ key: "cli", basis_points: 1234 }] },
    { dimension: "thread_source", rows: [{ key: "user", basis_points: 1 }] },
    { dimension: "turn_trigger", rows: [{ key: "composer", basis_points: 1.1 }] },
  ];
  const report = decodePlanHistory({ ...snapshot, periods: [{ ...five, breakdowns }] });
  assert.deepEqual(periodDetails(report, report.fiveHour[0]), [
    "5-hour usage: 125% (current at last update)",
    "Start: 2026-09-02 10:00:00 UTC",
    "End: 2026-09-02 15:00:00 UTC",
    "Accounting incomplete. Some usage may be missing.",
    ...planSummary(report),
    "Percentages use the full allowance for this period.",
    "Model",
    "  alpha: 125%",
    "  beta: 0%",
    "Surface",
    "  CLI: 12.34%",
    "Thread source",
    "  Tasks: 0.01%",
    "Turn trigger (Tasks only)",
    "  User messages: 0.011%",
  ]);
});

test("missing or unsupported breakdowns and missing usage are not converted to zero", () => {
  for (const breakdowns of [
    undefined,
    null,
    [],
    [{ dimension: "model", rows: [] }],
    [{ dimension: "constructor", rows: [{ key: "hidden", basis_points: 42 }] }],
  ]) {
    const report = decodePlanHistory({
      ...snapshot,
      periods: [{ ...weekly, used_basis_points: undefined, breakdowns }],
    });
    const details = periodDetails(report, report.weekly[0]);
    assert.equal(details[0], "Weekly usage: unknown (current at last update)");
    assert.equal(details.at(-1), "No breakdown available for this period.");
    assert.doesNotMatch(details.join("\n"), /%|hidden|Accounting incomplete/u);
  }
});

test("plan details sanitize and bound labels without exposing IDs or raw plan metadata", () => {
  const esc = String.fromCharCode(27);
  const rows = [
    { key: `${esc}[31malpha${esc}[0m\n\u202ebeta`, basis_points: 50 },
    { key: "  ", basis_points: 25 },
    { key: "x".repeat(5000), basis_points: 10 },
  ];
  const period = { ...five, id: "private-id", plan_type: "private-plan", breakdowns: [{ dimension: "model", rows }] };
  const report = decodePlanHistory({ ...snapshot, periods: [period] });
  const details = periodDetails(report, report.fiveHour[0]);
  assert.ok(details.includes("  alpha beta: 0.5%"));
  assert.ok(details.includes("  Unknown: 0.25%"));
  assert.ok(details.every((line) => line.length < 100));
  assert.doesNotMatch(details.join(""), /private|\n|\p{Bidi_Control}/u);
});

test("plan period IDs and the 1,000-period bound apply across both windows of one snapshot", () => {
  const periods = Array.from({ length: 1000 }, (_, i) => ({ ...(i % 2 ? five : weekly), id: String(i) }));
  const report = decodePlanHistory({ ...snapshot, periods });
  assert.equal(report.fiveHour.length, 500);
  assert.equal(report.weekly.length, 500);
  assert.throws(() => decodePlanHistory({ ...snapshot, periods: [...periods, five] }));
  assert.throws(() => decodePlanHistory({ ...snapshot, periods: [five, { ...weekly, id: five.id }] }));
  assert.equal(decodePlanHistory({ ...snapshot, periods: [{ ...weekly, id: five.id }] }).weekly.length, 1);
});

test("malformed plan metadata, periods and amounts fail without reflecting wire values", () => {
  const invalidPeriod = [
    { id: "  " },
    { id: 1 },
    { plan_type: null },
    { window_minutes: 60 },
    { window_minutes: "300" },
    { starts_at: "private wire value" },
    { starts_at: "2026-02-29T00:00:00Z" },
    { ends_at: "2026-09-02T15:00:00" },
    { ends_at: five.starts_at },
    { ends_at: "2026-09-02T09:59:59Z" },
    { accounting_complete: "false" },
    { used_basis_points: Number.POSITIVE_INFINITY },
    { used_basis_points: "12500" },
    { breakdowns: {} },
    { breakdowns: [{ dimension: null, rows: [] }] },
    { breakdowns: [{ dimension: "model", rows: {} }] },
    { breakdowns: [{ dimension: "model", rows: [{ key: 42, basis_points: 10 }] }] },
    { breakdowns: [{ dimension: "surface", rows: [{ key: "private", basis_points: null }] }] },
    { breakdowns: [{ dimension: "thread_source", rows: [{ key: "private", basis_points: Number.NaN }] }] },
  ];
  for (const overrides of [
    { data_as_of: "private wire value" },
    { coverage_start: "2026-09-02" },
    { coverage_complete: undefined },
    { approximate: null },
    { boundary_tolerance_seconds: -1 },
    { periods: null },
    { periods: [null] },
    { data_as_of: null, periods: [null] },
    ...invalidPeriod.map((changes) => ({ periods: [{ ...five, ...changes }] })),
  ]) {
    assert.throws(
      () => decodePlanHistory({ ...snapshot, ...overrides }),
      (error) => error instanceof Error && !error.message.includes("private"),
    );
  }
});
