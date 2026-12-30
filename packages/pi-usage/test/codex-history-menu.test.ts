import assert from "node:assert/strict";
import { type ExtensionCommandContext, initTheme } from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { afterEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import usageExtension from "../src/usage.js";
import { accounts, credential, model, plan, quota, registry, root } from "./fixtures/codex-history.js";
import { queryUsage } from "./fixtures/usage-client.js";

initTheme("dark", false);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const historyPath = "usage/plan_limit_history?days=7";
const dailyPath = "usage/daily-token-usage-breakdown";
const workspacePath = "usage/daily-workspace-user-token-usage-breakdown";
const date = "2026-09-02";
const row = {
  date,
  attribution: [
    { model: "Synthetic model", surface: "cli", thread_source: "user", turn_trigger: "composer", value: 12.5 },
  ],
  product_surface: "cli",
  credit_amount: -0.004,
  totals: { turns: 8 },
  clients: [{ client_id: "CODEX_CLI", turns: 5 }],
  plugin_usage_overviews: [{ display_name: "My plugin", invocation_counts: 4 }],
  skill_usage_overviews: [{ display_name: "My skill", invocation_counts: 6 }],
  models: [{ model: "Synthetic model", turns: 7, text_output_tokens: 43, speed: "fast", on_demand_credits: 0.5 }],
  premium_usage_values: { credit_usage_credits: { cli: 0.4 } },
  values: { sku: 2.5 },
};

type Choice = string | RegExp;
const matches = (line: string, choice: Choice) => (typeof choice === "string" ? line === choice : choice.test(line));

function menu(mode: "tui" | "rpc", initial = "plus") {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(`${date}T12:00:00Z`));
  const state = {
    plan: initial,
    credential: credential(),
    respond: (_path: string): Response | Promise<Response> | undefined => undefined,
  };
  const paths: string[] = [];
  const frames: string[] = [];
  const errors: string[] = [];
  let httpSignal: AbortSignal | null | undefined;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    assert.ok(url.startsWith(root));
    const path = url.slice(root.length);
    paths.push(path);
    httpSignal = init.signal;
    const override = state.respond(path);
    if (override) return override;
    if (path === "usage") return Response.json(quota);
    if (path === "accounts/check") return Response.json(accounts(state.plan));
    if (path === historyPath) return Response.json(plan);
    return Response.json({
      data: [row],
      series: [{ key: "sku", label: "Test series" }],
      breakdown: new URL(url).searchParams.get("breakdown"),
    });
  });
  const tui = createTuiHarness({ width: 100, rows: 40 });
  const mock = createMockPi();
  usageExtension(mock.pi, { credentialReader: () => state.credential });
  const command = mock.commands.get("usage");
  assert.ok(command);
  const context = createMockContext({
    mode,
    hasUI: true,
    model: { ...model },
    modelRegistry: registry(() => state.credential),
  });
  const ctx: ExtensionCommandContext = context.ctx;
  const run = async (...choices: Choice[]) => {
    const steps = [...choices];
    if (mode === "rpc") {
      ctx.ui.select = async (title, options) => {
        frames.push([title, ...options].join("\n"));
        const step = steps.shift();
        const choice = step && options.find((option) => matches(option, step));
        if (!choice) errors.push(`Expected ${step} in ${title}: ${options.join(",")}`);
        return choice || undefined;
      };
    } else ctx.ui.custom = tui.custom;
    const running = command.handler("", ctx);
    if (mode === "tui") {
      for (const step of choices) {
        await vi.waitFor(
          () => {
            assert.ok(tui.isOpen);
            assert.doesNotMatch(
              tui.render().join("\n"),
              /Checking current usage|Checking Codex account|Loading usage history/,
            );
          },
          { interval: 5 },
        );
        const screen = tui.resultPromise;
        for (const width of [32, 100]) {
          const lines = tui.render(width);
          assert.ok(lines.every((line) => visibleWidth(line) <= width));
          frames.push(lines.join("\n"));
        }
        if (step === "Back") tui.press("tui.select.cancel");
        else if (step === "Close") tui.press("ctrl+c");
        else {
          let found = false;
          for (let i = 0; i < 40; i++) {
            const selected = tui
              .render()
              .find((line) => /^[→›] /u.test(line))
              ?.slice(2)
              .trim();
            if (selected && matches(selected, step)) {
              found = true;
              break;
            }
            tui.press("tui.select.down");
          }
          assert.ok(found, `Expected ${step} in ${tui.render().join("\n")}`);
          tui.press("tui.select.confirm");
        }
        steps.shift();
        await screen;
      }
    }
    await running;
    assert.deepEqual(errors, []);
    assert.deepEqual(steps, []);
    return frames.join("\n");
  };
  return { ctx, mock, command, context, run, state, paths, frames, tui, signal: () => httpSignal };
}

for (const mode of ["rpc", "tui"] as const) {
  test(`${mode}: seven-day plan history, retry, detail and back keep quota isolated`, async () => {
    const { run, state, paths, context } = menu(mode);
    let unavailable = true;
    state.respond = (path) => {
      if (unavailable && path === historyPath) {
        unavailable = false;
        return new Response("private response", { status: 404 });
      }
    };
    const frames = await run(
      "Usage history",
      "Plan history",
      "Try again",
      "5-hour limits",
      /^09-02 /,
      ...(mode === "rpc" ? ["Next"] : []),
      "Back",
      "Back",
      "Weekly limits",
      "Back",
      "Back",
      "Back",
      "Close",
    );
    assert.match(frames, /unavailable for this account/);
    assert.match(frames, /125% current incomplete/);
    assert.match(frames, /Synthetic model: 42.5%/);
    assert.match(frames, /Period coverage is incomplete/);
    assert.doesNotMatch(frames, /not-a-display-id|private response|private-refresh|workspace-fixture/);
    assert.deepEqual(paths, ["usage", "accounts/check", historyPath, historyPath]);
    assert.match(context.statuses.get("usage") ?? "", /80%/);
  });

  test(`${mode}: daily trends, local groups, credits and activity fetch only the selected report`, async () => {
    const { run, paths } = menu(mode);
    const frames = await run(
      "Usage history",
      "Daily usage",
      "Group by model",
      /^2026-09-02 /,
      "Back",
      "Show 30 days",
      "Back",
      "Credits",
      "Show 30 days",
      /^2026-09-02 /,
      "Back",
      "Back",
      "Messages",
      "Group by model",
      "Back",
      "Plugins",
      "Back",
      "Skills",
      "Back",
      "Refresh history",
      "Back",
      "Close",
    );
    assert.match(frames, /Synthetic model: 12.5/);
    assert.match(frames, /relative usage by model/);
    assert.match(frames, /CLI: -0.004/);
    assert.match(frames, /turns by model/);
    assert.match(frames, /Top plugins only/);
    assert.match(frames, /Top skills only/);
    assert.deepEqual(
      paths.map((path) => path.split("?")[0]),
      [
        "usage",
        "accounts/check",
        dailyPath,
        dailyPath,
        "usage/credit-usage-events",
        "analytics/daily-workspace-usage-counts",
        "analytics/daily-plugin-usage-metrics",
        "analytics/daily-skill-usage-metrics",
        "accounts/check",
      ],
    );
    assert.match(paths[2], /start_date=2026-08-27&end_date=2026-09-02/);
    assert.match(paths[3], /start_date=2026-08-04&end_date=2026-09-02/);
  });

  test(`${mode}: refresh follows the current server plan, including distinct team and business routing`, async () => {
    const { run, state, paths } = menu(mode, "team");
    let reads = 0;
    state.respond = (path) => {
      if (path === "accounts/check" && reads++ === 1) state.plan = "business";
    };
    const frames = await run(
      "Usage history",
      "Workspace usage",
      "Group by token type",
      "Back",
      "Workspace credits",
      "Group by speed",
      "Back",
      "Refresh history",
      "Workspace usage",
      "Back",
      "Workspace credits",
      "Group by reasoning effort",
      "Back",
      "Back",
      "Close",
    );
    assert.match(frames, /tokens by token type/);
    assert.match(frames, /credits by speed/);
    assert.match(frames, /credits by reasoning effort/);
    assert.doesNotMatch(frames, /Plan history|Daily usage|Messages/);
    assert.deepEqual(
      paths.map((path) => path.split("?")[0]),
      [
        "usage",
        "accounts/check",
        workspacePath,
        "accounts/check",
        workspacePath,
        "usage/daily-workspace-user-credit-usage",
        "usage/daily-workspace-user-credit-usage",
      ],
    );
    assert.doesNotMatch(paths[2], /breakdown_by/);
    assert.match(paths[4], /modes=codex&modes=work/);
    assert.match(paths[6], /breakdown=reasoning_effort/);
  });

  test(`${mode}: missing surface credits do not hide model credits in the same response`, async () => {
    const { run, state, paths } = menu(mode, "team");
    state.respond = (path) =>
      path.startsWith(workspacePath) ? Response.json({ data: [{ date, models: row.models }] }) : undefined;
    const frames = await run(
      "Usage history",
      "Workspace credits",
      "Group by model",
      /^2026-09-02 /,
      "Back",
      "Back",
      "Back",
      "Close",
    );
    assert.match(frames, /missing or invalid data/);
    assert.match(frames, /Synthetic model: 0.5/);
    assert.equal(paths.filter((p) => p.startsWith(workspacePath)).length, 1);
  });

  test(`${mode}: unknown plans and denied reports never cause fallback or stifle other reports`, async () => {
    const { run, state, paths } = menu(mode, "unknown");
    let first = true;
    state.respond = (path) => {
      if (path === "accounts/check" && first) {
        first = false;
        state.plan = "plus";
        return Response.json(accounts("unknown"));
      }
      if (path === historyPath) return new Response("private denial", { status: 403 });
    };
    const frames = await run("Usage history", "Try again", "Plan history", "Back", "Skills", "Back", "Back", "Close");
    assert.match(frames, /No supported plan/);
    assert.match(frames, /Access denied/);
    assert.doesNotMatch(frames, /private denial/);
    assert.deepEqual(
      paths.map((path) => path.split("?")[0]),
      ["usage", "accounts/check", "accounts/check", "usage/plan_limit_history", "analytics/daily-skill-usage-metrics"],
    );
  });
}

test("a changed user during discovery, a report read or detail selection cannot see the previous result", async () => {
  for (const boundary of ["accounts/check", historyPath, "detail"]) {
    const { state, ctx, command, paths, frames, context } = menu("rpc");
    state.respond = (path) => {
      if (path === boundary) state.credential = credential("bob");
    };
    const actions = ["Usage history", "Plan history", "5-hour limits"];
    ctx.ui.select = async (title, options) => {
      frames.push(title);
      if (actions.length) return actions.shift();
      if (boundary === "detail" && title.startsWith("5-hour limits")) {
        state.credential = credential("bob");
        return options[0];
      }
      return undefined;
    };
    await command.handler("", ctx);
    assert.doesNotMatch(frames.join("\n"), /Synthetic model|Period details/);
    assert.match(context.notifications.at(-1)?.message ?? "", /could not be verified/);
    assert.equal(paths.filter((path) => path !== "usage").length, boundary === "accounts/check" ? 1 : 2);
  }
});

test("RPC rechecks the grant before each review page and before returning to current quota", async () => {
  for (const boundary of ["Next", "Back"]) {
    const { state, ctx, command, frames, context } = menu("rpc");
    const steps =
      boundary === "Next" ? ["Usage history", "Plan history", "5-hour limits", /^09-02 /] : ["Usage history"];
    ctx.ui.select = async (title, options) => {
      frames.push(title);
      const step = steps.shift();
      if (step) return options.find((option) => matches(option, step));
      if (state.credential.access !== credential().access) return undefined;
      assert.ok(options.includes(boundary));
      state.credential = credential("bob");
      return boundary;
    };
    await command.handler("", ctx);
    assert.doesNotMatch(frames.join("\n"), /Synthetic model|Page 2/);
    assert.equal(frames.filter((title) => title.startsWith("Provider usage")).length, 1);
    assert.match(context.notifications.at(-1)?.message ?? "", /could not be verified/);
  }
});

test("an ordinary status refresh does not cancel an in-flight report on the same grant", async () => {
  const { state, ctx, command, mock, frames, context, signal } = menu("rpc");
  const request = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  state.respond = (path) => {
    if (path === historyPath) {
      started.resolve();
      return request.promise;
    }
  };
  const choices = ["Usage history", "Plan history", "5-hour limits"];
  ctx.ui.select = async (title) => {
    frames.push(title);
    return choices.shift();
  };
  try {
    await mock.events.get("session_start")?.[0]?.({}, ctx);
    await vi.waitFor(() => assert.match(context.statuses.get("usage") ?? "", /80%/));
    const running = command.handler("", ctx);
    await started.promise;
    const pending = signal();
    assert.ok(pending);
    vi.setSystemTime(new Date(`${date}T12:06:00Z`));
    await mock.events.get("turn_start")?.[0]?.({}, ctx);
    await vi.waitFor(() => assert.match(context.statuses.get("usage") ?? "", /80%/));
    assert.ok(!pending.aborted);
    request.resolve(Response.json(plan));
    await running;
    assert.match(frames.join("\n"), /5-hour limits/);
  } finally {
    await mock.events.get("session_shutdown")?.[0]?.({}, ctx);
  }
});

test("startup, status refresh, other/all-provider views and API v1 never request history", async () => {
  const { ctx, mock, run, paths, context } = menu("rpc");
  const other = { id: "another", name: "Other", provider: "openrouter", baseUrl: "https://openrouter.ai/api/v1" };
  Object.assign(ctx.modelRegistry, {
    getAll: () => [model, other],
    getAvailable: () => [model, other],
    getProviderAuthStatus: (id: string) => ({ configured: [model.provider, other.provider].includes(id) }),
    getProviderDisplayName: (id: string) => id,
    getProviderAuth: async (id: string) =>
      id === other.provider ? undefined : { source: "OAuth", auth: { apiKey: credential().access } },
  });
  try {
    await mock.events.get("session_start")?.[0]?.({}, ctx);
    await vi.waitFor(() => assert.match(context.statuses.get("usage") ?? "", /80%/));
    vi.setSystemTime(new Date(`${date}T12:06:00Z`));
    await mock.events.get("turn_start")?.[0]?.({}, ctx);
    await vi.waitFor(() => assert.equal(paths.length, 2));
    await run("View another configured provider…", "openrouter", "View all configured providers…", "Close");
    const result = await queryUsage(mock.pi, ctx, { refresh: true });
    assert.equal(result.status, "ready");
    assert.doesNotMatch(JSON.stringify(result), /history|periods|attribution/i);
    assert.ok(paths.length >= 3);
    assert.deepEqual([...new Set(paths)], ["usage"]);
  } finally {
    await mock.events.get("session_shutdown")?.[0]?.({}, ctx);
  }
});

test("Escape cancels the pending report without changing the quota or retaining history", async () => {
  const { ctx, command, tui, signal, state, context, paths } = menu("tui");
  const request = Promise.withResolvers<Response>();
  state.respond = (path) => (path === historyPath ? request.promise : undefined);
  ctx.ui.custom = tui.custom;
  const running = command.handler("", ctx);
  const wait = async (pattern: RegExp) =>
    vi.waitFor(
      () => {
        assert.ok(tui.isOpen);
        assert.match(tui.render().join("\n"), pattern);
      },
      { interval: 5 },
    );
  await wait(/Provider usage/);
  for (let index = 0; index < 3; index++) tui.press("tui.select.down");
  tui.press("tui.select.confirm");
  await wait(/Plan history/);
  tui.press("tui.select.confirm");
  await wait(/Loading usage history/);
  const pending = signal();
  assert.ok(pending);
  tui.press("tui.select.cancel");
  await wait(/Provider usage/);
  assert.ok(pending.aborted);
  request.resolve(Response.json(plan));
  tui.press("ctrl+c");
  await running;
  assert.deepEqual(paths, ["usage", "accounts/check", historyPath]);
  assert.match(context.statuses.get("usage") ?? "", /80%/);
});

for (const event of ["session_start", "session_shutdown", "model_select"] as const) {
  test(`${event} cancels a pending history read without showing late data`, async () => {
    const { ctx, command, mock, signal, state, frames } = menu("rpc");
    const request = Promise.withResolvers<Response>();
    const started = Promise.withResolvers<void>();
    state.respond = (path) => {
      if (path === historyPath) {
        started.resolve();
        return request.promise;
      }
    };
    const steps = ["Usage history", "Plan history"];
    ctx.ui.select = async (title) => {
      frames.push(title);
      return steps.shift();
    };
    const running = command.handler("", ctx);
    await started.promise;
    const pending = signal();
    assert.ok(pending);
    await mock.events.get(event)?.[0]?.({ model }, ctx);
    assert.ok(pending.aborted);
    await running;
    request.resolve(Response.json(plan));
    assert.equal(frames.length, 2);
    await mock.events.get("session_shutdown")?.[0]?.({}, ctx);
  });
}
