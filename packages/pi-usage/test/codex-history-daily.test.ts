import assert from "node:assert/strict";
import { test } from "vitest";
import { decodeDailyReport } from "../src/codex-history-daily.js";
import type { DailyKind, DailyRequest, Grouping, HistoryFamily } from "../src/codex-history-types.js";

const start = "2024-02-28";
const date = "2024-02-29";
const end = "2024-03-01";
const freshness = "2024-03-02T01:30:00.123+02:00";
const updatedAt = Date.UTC(2024, 2, 1, 23, 30, 0, 123);

function request(kind: DailyKind, group: Grouping, family: HistoryFamily = "consumer"): DailyRequest {
  return { kind, group, family, start, end };
}

function day(date: string, total: number, amounts: Record<string, number>) {
  return { date, total, values: Object.entries(amounts).map(([label, value]) => ({ label, value })) };
}

const invalidCounts = [-1, 0.5, "7", Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1];

test("complete in-range attribution wins for all four groupings and retains non-task usage and unknowns", () => {
  const payload = {
    units: "credits",
    data_freshness_ts: freshness,
    data: [
      { date: "2024-02-27", product_surface_usage_values: { cli: 100 } },
      {
        date,
        product_surface_usage_values: { cli: 999 },
        models: [{ model: "ignored", credits: 999 }],
        attribution: [
          { model: "alpha", surface: "cli", thread_source: "user", turn_trigger: "composer", value: 30 },
          { model: "alpha", surface: "desktop_app", thread_source: "subagent", value: 70 },
          { model: "tiny", surface: "\x1b[31mnew\napp", thread_source: "future", turn_trigger: "goal", value: 0.1 },
        ],
      },
      { date: end, attribution: [] },
    ],
  };
  for (const [group, values] of [
    ["model", { alpha: 100, tiny: 0.1 }],
    ["surface", { CLI: 30, "Desktop app": 70, "new app": 0.1 }],
    ["feature", { Tasks: 30, Subagents: 70, future: 0.1 }],
    ["trigger", { "User messages": 30, Unknown: 70, Goals: 0.1 }],
  ] as const) {
    assert.deepEqual(decodeDailyReport(payload, request("daily", group)), {
      unit: "relative usage",
      group,
      updatedAt,
      days: [day(date, 100.1, values), day(end, 0, {})],
    });
  }
});

test("mixed attribution uses only legacy fields for the whole range and reports the actual grouping", () => {
  const data = [
    {
      date: end,
      attribution: null,
      product_surface_usage_values: { work_web: 2 },
      models: [{ model: "beta", credits: 2 }],
    },
    {
      date: start,
      attribution: [{ thread_source: "user", value: 999 }],
      product_surface_usage_values: { cli: 3, desktop_app: 5, work_desktop: 1 },
      models: [{ model: "alpha", credits: 9 }],
    },
  ];
  for (const group of ["surface", "feature", "trigger"] as const) {
    assert.deepEqual(decodeDailyReport({ units: "credits", data }, request("daily", group)), {
      unit: "credits",
      group: "surface",
      days: [day(start, 9, { Codex: 8, Work: 1 }), day(end, 2, { Work: 2 })],
    });
  }
  assert.deepEqual(decodeDailyReport({ data }, request("daily", "model")).days, [
    day(start, 9, { alpha: 9 }),
    day(end, 2, { beta: 2 }),
  ]);
});

test("only legacy relative models below 1% of the range are combined with Other", () => {
  const data = [
    {
      date: start,
      models: [
        { model: "major", credits: 98.5 },
        { model: "edge", credits: 0.5 },
      ],
    },
    {
      date: end,
      models: [
        { model: "edge", credits: 0.5 },
        { model: "tiny", credits: 0.3 },
        { model: "OTHER", credits: 0.2 },
      ],
    },
  ];
  const model = request("daily", "model");
  assert.deepEqual(decodeDailyReport({ units: "future_unit", data }, model), {
    unit: "relative usage",
    group: "model",
    days: [day(start, 99, { major: 98.5, edge: 0.5 }), day(end, 1, { edge: 0.5, Other: 0.5 })],
  });
  assert.deepEqual(
    decodeDailyReport({ units: "credits", data }, model).days[1],
    day(end, 1, { edge: 0.5, tiny: 0.3, Other: 0.2 }),
  );
});

test("missing daily breakdowns and invalid usage are unavailable, not zero or a substitute grouping", () => {
  const model = request("daily", "model");
  for (const row of [
    { product_surface_usage_values: {} },
    { models: [{ model: "a", on_demand_credits: 8 }] },
    {
      models: [
        { model: "a", credits: -1 },
        { model: "a", credits: 2 },
      ],
    },
    { attribution: "bad", models: [] },
    { attribution: [{ model: "a", value: -1 }] },
    { attribution: [{ model: "a", value: null }] },
    { attribution: [{ model: 7, value: 1 }] },
  ]) {
    assert.throws(() => decodeDailyReport({ data: [{ date, ...row }] }, model));
  }
  const data = [
    { date, attribution: [{ value: 5 }] },
    { date: end, product_surface_usage_values: {} },
  ];
  assert.throws(() => decodeDailyReport({ data }, request("daily", "feature")));
  assert.throws(() =>
    decodeDailyReport({ data: [{ date, product_surface_usage_values: { cli: -0.1 } }] }, request("daily", "surface")),
  );
});

test("personal credit events use inclusive UTC dates, preserve signed activity and never fill missing days", () => {
  const credits = request("credits", "surface");
  const event = (date: string, credit_amount: number, product_surface = "cli") => ({
    date,
    product_surface,
    credit_amount,
  });
  const outside = [event(`${start}T00:30:00+01:00`, 1), event(`${end}T23:15:00-02:00`, 2)];
  for (const data of [[], outside]) assert.deepEqual(decodeDailyReport({ data }, credits).days, []);
  const data = [
    ...outside,
    event("2024-03-02T00:30:00+01:00", -0.004, "desktop_app"),
    event("2024-02-27T23:00:00-01:00", 0.008),
    event(start, -0.004),
    event(start, 2, "web"),
    event(start, -2, "web"),
  ];
  assert.deepEqual(decodeDailyReport({ data }, credits), {
    unit: "credits",
    group: "surface",
    days: [day(start, 0.004, { CLI: 0.004, Web: 0 }), day(end, -0.004, { "Desktop app": -0.004 })],
  });
});

test("personal credits require a surface and finite signed amounts including after aggregation", () => {
  const credits = request("credits", "surface");
  const event = { date, product_surface: "web", credit_amount: Number.MAX_VALUE };
  for (const data of [
    [{ date, credit_amount: 1 }],
    [event, event],
    [event, { ...event, product_surface: "cli" }],
    ...[undefined, null, "1", Number.NaN, Number.NEGATIVE_INFINITY].map((credit_amount) => [
      { ...event, credit_amount },
    ]),
  ]) {
    assert.throws(() => decodeDailyReport({ data }, credits));
  }
});

test("messages take turns from totals and assign each record's remainder to Other", () => {
  const data = [
    {
      date,
      totals: { turns: 10, users: 99, text_total_tokens: 700 },
      clients: [
        { client_id: "CODEX_DESKTOP_APP", turns: 2 },
        { client_id: "CODEX_WORK_DESKTOP", turns: 3 },
        { client_id: "future_client", turns: 1 },
      ],
      models: [
        { model: "a", turns: 7 },
        { model: "CODEX-AUTO-REVIEW", turns: 1 },
      ],
    },
    { date, totals: { turns: 2 }, models: [{ model: "OTHER", turns: 2 }] },
    { date: end, totals: { turns: 0 } },
  ];
  assert.deepEqual(decodeDailyReport({ data }, request("messages", "surface")), {
    unit: "turns",
    group: "surface",
    days: [day(date, 12, { "Desktop app": 5, Other: 7 }), day(end, 0, {})],
  });
  assert.deepEqual(
    decodeDailyReport({ data }, request("messages", "model")).days[0],
    day(date, 12, { a: 7, Other: 5 }),
  );
});

test("messages reject unsupported groupings, missing totals and inconsistent or invalid counts", () => {
  assert.throws(() => decodeDailyReport({ data: [] }, request("messages", "trigger")));
  const model = request("messages", "model");
  const totals = { turns: 2 };
  for (const row of [
    { models: [{ model: "a", turns: 2 }] },
    { totals: { credits: 10 } },
    {
      totals,
      models: [
        { model: "a", turns: 1 },
        { model: "b", turns: 2 },
      ],
    },
    { totals, models: [{ model: "a", credits: 1 }] },
    ...invalidCounts.map((turns) => ({ totals: { turns } })),
    ...invalidCounts.map((turns) => ({ totals, models: [{ model: "a", turns }] })),
  ]) {
    const data = [
      { date, ...row },
      { date, totals },
    ];
    assert.throws(() => decodeDailyReport({ data }, model));
  }
});

for (const [kind, group, field] of [
  ["plugins", "plugin", "plugin_usage_overviews"],
  ["skills", "skill", "skill_usage_overviews"],
] as const) {
  test(`${kind} aggregate reported invocations, sanitize display names and distinguish empty from unavailable`, () => {
    const tool = { display_name: "\x1b[31mExample\n\u202eTool", invocation_counts: 2, plugin_id: "private" };
    const tools = [tool, tool, { display_name: " ", invocation_counts: 0 }];
    const data = [
      { date, [field]: tools },
      { date: end, [field]: [] },
    ];
    for (const family of ["consumer", "business", "enterprise"] as const) {
      assert.deepEqual(decodeDailyReport({ data, data_freshness_ts: freshness }, request(kind, group, family)), {
        unit: "invocations",
        group,
        updatedAt,
        days: [day(date, 4, { "Example Tool": 4, Unknown: 0 }), day(end, 0, {})],
      });
    }
    const decode = (items: unknown) => decodeDailyReport({ data: [{ date, [field]: items }] }, request(kind, group));
    assert.ok(decode([{ ...tool, display_name: "a".repeat(500) }]).days[0].values[0].label.length <= 64);
    for (const invalid of [
      undefined,
      null,
      {},
      [{ ...tool, display_name: 1 }],
      [tool, { ...tool, invocation_counts: Number.MAX_SAFE_INTEGER }],
    ]) {
      assert.throws(() => decode(invalid));
    }
    for (const invocation_counts of [undefined, ...invalidCounts]) {
      assert.throws(() => decode([{ ...tool, invocation_counts }]));
    }
  });
}

test("workspace tokens prefer groups over models and expose only reported text components", () => {
  const groups = [
    {
      dimensions: { model: "a" },
      text_total_tokens: 999,
      uncached_text_input_tokens: 10,
      cached_text_input_tokens: 80,
      text_output_tokens: 10,
    },
    { dimensions: { model: "a" }, is_other: true, text_output_tokens: 1 },
    { dimensions: {}, cached_text_input_tokens: 3 },
  ];
  const data = [{ date, groups, models: [{ model: "ignored", text_total_tokens: 999 }] }];
  for (const family of ["business", "enterprise"] as const) {
    assert.deepEqual(
      decodeDailyReport({ data, units: "credits", data_freshness_ts: freshness }, request("tokens", "model", family)),
      {
        unit: "tokens",
        group: "model",
        updatedAt,
        days: [day(date, 104, { a: 100, Other: 1, Unknown: 3 })],
      },
    );
    assert.deepEqual(decodeDailyReport({ data }, request("tokens", "token_type", family)).days, [
      day(date, 104, { "Uncached input": 10, "Cached input": 83, Output: 11 }),
    ]);
  }
});

test("model totals are not added to components, and a zero placeholder does not hide active models", () => {
  const models = [
    { model: "a", text_total_tokens: 10, text_output_tokens: 10, credits: 123 },
    { model: "b", text_total_tokens: 0, text_output_tokens: 5 },
  ];
  const model = request("tokens", "model", "business");
  const type = request("tokens", "token_type", "business");
  const data = [{ date, models }];
  assert.deepEqual(decodeDailyReport({ data }, model).days, [day(date, 15, { a: 10, b: 5 })]);
  assert.deepEqual(decodeDailyReport({ data }, type).days, [day(date, 15, { Output: 15 })]);
  for (const total of [0, 123]) {
    const payload = { data: [{ date, models: [{ model: "a", text_total_tokens: total }] }] };
    assert.deepEqual(decodeDailyReport(payload, model).days, [day(date, total, { a: total })]);
    assert.throws(() => decodeDailyReport(payload, type));
  }
});

test("workspace tokens never substitute credits or accept malformed or unsafe counts", () => {
  assert.throws(() => decodeDailyReport({ data: [] }, request("tokens", "speed", "business")));
  for (const group of ["model", "token_type"] as const) {
    const tokens = request("tokens", group, "enterprise");
    for (const row of [
      {},
      { models: [{ model: "a", credits: 100, on_demand_credits: 9 }] },
      { groups: [{ dimensions: { model: "a" }, credits: 10 }] },
      { groups: [{ dimensions: { model: "a" }, text_total_tokens: 10 }] },
      { models: [{ model: "a", cached_text_input_tokens: Number.MAX_SAFE_INTEGER, text_output_tokens: 1 }] },
      ...invalidCounts.map((n) => ({ models: [{ model: "a", text_total_tokens: n }] })),
      ...invalidCounts.map((n) => ({ groups: [{ dimensions: { model: "a" }, text_output_tokens: n }] })),
    ]) {
      assert.throws(() => decodeDailyReport({ data: [{ date, ...row }] }, tokens));
    }
  }
});

test("Business credits use premium surface or reported on-demand amounts, never usage or personal events", () => {
  const row = {
    date,
    product_surface: "web",
    credit_amount: 999,
    premium_usage_values: { credit_usage_credits: { cli: 2, web: -0.25 }, total_usage_credits: { web: 99 } },
    models: [
      { model: "a", speed: "fast", credits: 99, on_demand_credits: 2 },
      { model: "a", on_demand_credits: -0.25 },
      { model: "b", speed: "standard", on_demand_credits: 0 },
      { model: "not reported", credits: 99 },
    ],
  };
  for (const [group, values] of [
    ["surface", { CLI: 2, Web: -0.25 }],
    ["model", { a: 1.75, b: 0 }],
    ["speed", { Fast: 2, Unknown: -0.25, Standard: 0 }],
  ] as const) {
    const credits = request("credits", group, "business");
    const unreported = { date: start, models: [{ model: "a", credits: 99, on_demand_credits: null }] };
    const data = group === "surface" ? [row] : [unreported, row];
    assert.deepEqual(decodeDailyReport({ data }, credits), {
      group,
      unit: "credits",
      days: [day(date, 1.75, values)],
    });
    const missing = { ...row, premium_usage_values: {}, models: [{ model: "a", credits: 9 }] };
    assert.throws(() => decodeDailyReport({ data: [missing] }, credits));
  }
});

test("Enterprise credits match the requested breakdown, join series labels and sum signed daily values only", () => {
  for (const group of ["surface", "model", "speed", "reasoning_effort"] as const) {
    const credits = request("credits", group, "enterprise");
    const breakdown = group === "surface" ? "product" : group;
    const payload = {
      breakdown,
      data_freshness_ts: freshness,
      series: [
        { key: "high", label: "High\x1b[0m", total: 100 },
        { key: "low", label: "Low", total: 200 },
      ],
      data: [{ date, values: { low: 12.5, high: -0.004 } }],
    };
    assert.deepEqual(decodeDailyReport(payload, credits), {
      group,
      unit: "credits",
      updatedAt,
      days: [day(date, 12.496, { Low: 12.5, High: -0.004 })],
    });
    assert.deepEqual(decodeDailyReport({ breakdown, data: [], series: [] }, credits).days, []);
    for (const invalid of [
      { breakdown: "surface" },
      { breakdown: undefined },
      { series: undefined },
      { series: [] },
      { series: [...payload.series, ...payload.series] },
      { data: [{ date, product_surface: "cli", credit_amount: 8 }] },
      { data: [{ date, values: { low: null } }] },
    ]) {
      assert.throws(() => decodeDailyReport({ ...payload, ...invalid }, credits));
    }
  }
});

test("invalid dates, timestamps and payload shapes fail without disclosing wire values", () => {
  const credits = request("credits", "surface");
  for (const payload of [
    {},
    { data: "private" },
    { data: [null] },
    { data: [], data_freshness_ts: "private" },
    { data: [], group_by: "month" },
    ...["private", "2024-02-30", "2024-02-29T00:00:00"].map((date) => ({
      data: [{ date, product_surface: "cli", credit_amount: 1 }],
    })),
  ]) {
    assert.throws(
      () => decodeDailyReport(payload, credits),
      (error) => error instanceof Error && !error.message.includes("private"),
    );
  }
  assert.throws(() => decodeDailyReport({ data: [] }, { ...credits, start: end, end: start }));
});
