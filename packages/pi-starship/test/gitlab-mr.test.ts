import { stripVTControlCharacters } from "node:util";
import { getCapabilities, setCapabilities, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { BUILT_IN_CONFIG, validateConfigDocument } from "../src/config.js";
import {
  inspectStatuslineModules,
  MODULE_DEFINITIONS,
  MODULE_NAMES,
  reachableModuleRequirements,
  renderStatusline,
  type StarshipRuntimeSnapshot,
} from "../src/modules/index.js";
import { wrapFormattedStatusline } from "../src/pi-starship.js";
import { STARSHIP_PRESETS } from "../src/presets/catalog.js";
import { queryGitlabMr } from "../src/runtime/gitlab-mr.js";
import type { WorkspaceExec, WorkspaceExecResult } from "../src/runtime/types.js";

const NOW = Date.parse("2026-08-02T12:00:00Z");
const CWD = "/work/fork checkout";
const URL = "https://gitlab.example.test:8443/group/repo/-/merge_requests/42";
const LINK = `\x1b]8;;${URL}\x07!42\x1b]8;;\x07`;
const APPROVAL = { approvals_left: 0, approved_by: [{ user: { id: 14 } }] };
const REVIEWERS_PATH = "projects/131/merge_requests/42/reviewers?per_page=100";
const APPROVALS_PATH = "projects/131/merge_requests/42/approvals";
const QUERY_OPTIONS = { cwd: CWD, platform: "linux", needsReview: true, environment: {} } as const;
const CAPABILITIES = getCapabilities();

beforeEach(() => {
  setCapabilities({ ...CAPABILITIES, hyperlinks: false });
});

afterEach(() => {
  setCapabilities(CAPABILITIES);
});

function mr(overrides: Record<string, unknown> = {}) {
  return {
    id: 980,
    iid: 42,
    state: "opened",
    draft: false,
    web_url: URL,
    target_project_id: 131,
    source_project_id: 979,
    head_pipeline: { status: "success" },
    description: "Fixture description does not belong in the snapshot.",
    ...overrides,
  };
}

function response(value: unknown, overrides: Partial<WorkspaceExecResult> = {}): WorkspaceExecResult {
  return { stdout: JSON.stringify(value), stderr: "", code: 0, killed: false, truncated: false, ...overrides };
}

function fixtureExec(core: unknown = mr(), reviewers: unknown = [], approvals: unknown = APPROVAL) {
  return vi
    .fn<WorkspaceExec>()
    .mockResolvedValueOnce(response(core))
    .mockResolvedValueOnce(response(reviewers))
    .mockResolvedValueOnce(response(approvals));
}

function runtime(gitlabMr?: StarshipRuntimeSnapshot["gitlabMr"]): StarshipRuntimeSnapshot {
  return {
    cwd: CWD,
    gitBranch: "feature",
    thinkingLevel: "off",
    turnCount: 0,
    activeTools: new Map(),
    isStreaming: false,
    tokenTotals: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
    usingSubscription: false,
    extensionStatuses: new Map(),
    now: new Date(NOW),
    gitlabMr,
  };
}

function readConfig(document: string) {
  return validateConfigDocument("/fixture/pi-starship.toml", document);
}

function fakeClock() {
  vi.useFakeTimers({ now: NOW, toFake: ["Date", "performance"] });
}

function reviewer(state: unknown, id: unknown = 15) {
  return { state, user: { id } };
}

test.each([
  ["linux", "glab"],
  ["win32", "glab.exe"],
] as const)(
  "%s uses fixed argv and a child-only environment for the MR and target-project GETs",
  async (platform, command) => {
    fakeClock();
    const controller = new AbortController();
    const retained = { PATH: "/tools/bin", HOME: "/fixture/home", GLAB_CONFIG_DIR: "/fixture/glab" };
    const overrides = {
      GITLAB_REPO: "other/repo",
      gitlab_host: "wrong.example.test",
      GL_HOST: "wrong.example.test",
      GITLAB_URI: "wrong.example.test",
      GITLAB_URL: "wrong.example.test",
      API_HOST: "wrong.example.test",
      API_PROTOCOL: "http",
      GLAB_REMOTE_ALIAS: "other",
      GIT_DIR: "/other/.git",
      GIT_WORK_TREE: "/other",
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "remote.origin.url",
      GIT_CONFIG_VALUE_0: "https://wrong.example.test/repo",
      CI_PROJECT_ID: "777",
      CI_SERVER_HOST: "wrong.example.test",
      CI_REPOSITORY_URL: "https://wrong.example.test/repo",
      GITLAB_CI: "true",
      GITLAB_TOKEN: "placeholder",
      gitlab_access_token: "placeholder",
      OAUTH_TOKEN: "placeholder",
      CI_JOB_TOKEN: "placeholder",
      GLAB_DEBUG_HTTP: "true",
      no_prompt: "false",
      GLAB_NO_PROMPT: "false",
      GLAB_ENABLE_CI_AUTOLOGIN: "true",
      CHECK_UPDATE: "true",
      GLAB_CHECK_UPDATE: "true",
    };
    const environment = Object.freeze({ ...retained, ...overrides });
    const childEnvironment = {
      ...retained,
      CHECK_UPDATE: "false",
      GLAB_CHECK_UPDATE: "false",
      GLAB_ENABLE_CI_AUTOLOGIN: "false",
      GLAB_NO_PROMPT: "true",
      NO_PROMPT: "true",
    };
    const originalProcessEnv = process.env.GITLAB_REPO;
    const exec = fixtureExec(mr({ project_id: 131 }));
    const snapshot = await queryGitlabMr(exec, { ...QUERY_OPTIONS, platform, signal: controller.signal, environment });

    const options = { cwd: CWD, signal: controller.signal, timeout: 10_000, environment: childEnvironment };
    expect(exec.mock.calls).toEqual([
      [command, ["mr", "view", "--output", "json"], { ...options, maxOutputBytes: 128 * 1024 }],
      [command, ["api", "--method", "GET", REVIEWERS_PATH], { ...options, maxOutputBytes: 64 * 1024 }],
      [command, ["api", "--method", "GET", APPROVALS_PATH], { ...options, maxOutputBytes: 64 * 1024 }],
    ]);
    expect(environment).toEqual({ ...retained, ...overrides });
    expect(process.env.GITLAB_REPO).toBe(originalProcessEnv);
    expect(snapshot).toEqual({ number: "42", link: "!42", state: "open", pipeline: "✓", review: "R✓", status: "R✓" });
    expect(Object.isFrozen(snapshot)).toBe(true);
  },
);

test.each([
  ["not a GitLab checkout", response(null, { code: 1, stderr: "no GitLab remotes found" })],
  ["no MR for branch", response(null, { code: 1, stderr: "no merge request found" })],
  ["not authenticated", response(null, { code: 1, stderr: "run glab auth login" })],
  ["missing executable", Object.assign(new Error("spawn glab ENOENT"), { code: "ENOENT" })],
  ["killed subprocess", response(mr(), { killed: true })],
  ["truncated subprocess", response(mr(), { truncated: true })],
  ["partial JSON", response(null, { stdout: '{"iid":42,' })],
  ["null response", response(null)],
  ["non-object response", response([mr()])],
  ["unknown state", response(mr({ state: "locked" }))],
  ["missing draft flags", response(mr({ draft: undefined }))],
  ["invalid draft cannot use legacy flag", response(mr({ draft: null, work_in_progress: false }))],
] satisfies [string, WorkspaceExecResult | Error][])("hides the module for %s", async (_name, result) => {
  const exec = vi.fn<WorkspaceExec>();
  if (result instanceof Error) exec.mockRejectedValueOnce(result);
  else exec.mockResolvedValueOnce(result);
  expect(await queryGitlabMr(exec, QUERY_OPTIONS)).toBeUndefined();
  expect(exec).toHaveBeenCalledTimes(1);
});

test("requires a positive safe integer iid, not a global id or a string", async () => {
  for (const iid of [undefined, -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1, "42"]) {
    expect(await queryGitlabMr(fixtureExec(mr({ iid })), QUERY_OPTIONS)).toBeUndefined();
  }
  expect(await queryGitlabMr(fixtureExec(mr({ iid: Number.MAX_SAFE_INTEGER })), QUERY_OPTIONS)).toMatchObject({
    number: String(Number.MAX_SAFE_INTEGER),
  });
});

test("omits review queries without a usable target, even when the source id is valid", async () => {
  for (const fields of [
    { target_project_id: undefined },
    { target_project_id: "131/merge_requests/99" },
    { target_project_id: 0 },
    { project_id: 979 },
  ]) {
    const exec = fixtureExec(mr(fields));
    expect(await queryGitlabMr(exec, QUERY_OPTIONS)).toMatchObject({ state: "open", review: "", pipeline: "✓" });
    expect(exec).toHaveBeenCalledTimes(1);
  }
});

test("prefers draft over work_in_progress and reads review only when requested", async () => {
  const exec = fixtureExec(mr({ work_in_progress: true, detailed_merge_status: "requested_changes" }));
  expect(await queryGitlabMr(exec, { ...QUERY_OPTIONS, needsReview: false })).toMatchObject({
    state: "open",
    review: "",
  });
  expect(exec).toHaveBeenCalledTimes(1);

  const draft = fixtureExec(
    mr({
      draft: undefined,
      work_in_progress: true,
      detailed_merge_status: "requested_changes",
      head_pipeline: { status: "failed" },
    }),
  );
  expect(await queryGitlabMr(draft, QUERY_OPTIONS)).toMatchObject({
    state: "draft",
    review: "R×",
    pipeline: "×",
    status: "D",
  });
  expect(draft).toHaveBeenCalledTimes(1);

  const draftWithReview = fixtureExec(mr({ draft: true }));
  expect(await queryGitlabMr(draftWithReview, QUERY_OPTIONS)).toMatchObject({
    state: "draft",
    review: "R✓",
    status: "D",
  });
  expect(draftWithReview).toHaveBeenCalledTimes(3);
});

test.each([
  ["merged", "M", "merged_at", "closed_at"],
  ["closed", "C", "closed_at", "merged_at"],
] as const)(
  "%s uses only its terminal timestamp and expires exactly after 24 hours",
  async (state, status, timestamp, otherTimestamp) => {
    fakeClock();
    const fields = mr({
      state,
      draft: "not applicable",
      detailed_merge_status: "requested_changes",
      head_pipeline: { status: "failed" },
      updated_at: new Date(NOW).toISOString(),
      [otherTimestamp]: new Date(NOW).toISOString(),
      [timestamp]: "2026-08-01T14:00:00+02:00",
    });
    vi.setSystemTime(NOW - 1);
    const exec = fixtureExec(fields);
    expect(await queryGitlabMr(exec, QUERY_OPTIONS)).toMatchObject({
      state,
      status,
      pipeline: "×",
      review: "",
      expiresAt: NOW,
    });
    expect(exec).toHaveBeenCalledTimes(1);

    vi.setSystemTime(NOW);
    expect(await queryGitlabMr(fixtureExec(fields), QUERY_OPTIONS)).toBeUndefined();
    for (const invalid of [undefined, null, "2026-08-02", "2026-02-30T11:59:59Z", new Date(NOW + 1).toISOString()]) {
      expect(await queryGitlabMr(fixtureExec({ ...fields, [timestamp]: invalid }), QUERY_OPTIONS)).toBeUndefined();
    }
  },
);

test.each([
  ["success", "✓"],
  ["failed", "×"],
  ["created", "…"],
  ["waiting_for_resource", "…"],
  ["preparing", "…"],
  ["pending", "…"],
  ["running", "…"],
  ["scheduled", "…"],
  ["manual", "!"],
  ["canceled", "⊘"],
  ["skipped", "-"],
  ["unknown", ""],
  [undefined, ""],
  [3, ""],
])("maps pipeline %s to %s without review", async (status, pipeline) => {
  const exec = fixtureExec(mr({ head_pipeline: { status } }));
  expect(await queryGitlabMr(exec, { ...QUERY_OPTIONS, needsReview: false })).toMatchObject({
    pipeline,
    status: pipeline,
  });
});

test.each([
  ["real approval and no required approvals left", [], APPROVAL, "R✓"],
  [
    "all known non-blocking reviewer states",
    ["unreviewed", "review_started", "reviewed", "approved", "unapproved"].map((state) => reviewer(state)),
    { ...APPROVAL, approved: true },
    "R✓",
  ],
  ["requested changes override approval", [reviewer("requested_changes")], APPROVAL, "R×"],
  ["short reviewer page can confirm approval", Array.from({ length: 99 }, () => reviewer("reviewed")), APPROVAL, "R✓"],
  ["full reviewer page cannot confirm approval", Array.from({ length: 100 }, () => reviewer("reviewed")), APPROVAL, ""],
  [
    "explicit requested changes still count on a full page",
    [reviewer("requested_changes"), ...Array.from({ length: 99 }, () => reviewer("reviewed"))],
    APPROVAL,
    "R×",
  ],
  ["zero required but no approval", [], { approvals_left: 0, approved_by: [] }, ""],
  ["requesting review is not an approval", [reviewer("unreviewed")], { approvals_left: 0 }, ""],
  ["unknown reviewer state", [reviewer("re_requested_review")], APPROVAL, ""],
  ["malformed reviewer", [reviewer("requested_changes", 0)], APPROVAL, ""],
  ["malformed reviewers endpoint", {}, APPROVAL, ""],
  ["malformed approver", [], { ...APPROVAL, approved_by: [{ user: { id: "14" } }] }, ""],
  ["approvals still required", [], { ...APPROVAL, approvals_left: 1 }, ""],
  ["coerced approvals_left is not evidence", [], { ...APPROVAL, approvals_left: "0" }, ""],
  ["explicitly not approved", [], { ...APPROVAL, approved: false }, ""],
] satisfies [string, unknown, unknown, string][])(
  "uses conservative review evidence: %s",
  async (_name, reviewers, approvals, review) => {
    const exec = fixtureExec(mr({ detailed_merge_status: "ci_must_pass" }), reviewers, approvals);
    expect(await queryGitlabMr(exec, QUERY_OPTIONS)).toMatchObject({ pipeline: "✓", review });
  },
);

test.each([
  ["failed", "requested_changes", "×"],
  ["pending", "requested_changes", "R×"],
  ["pending", "approved", "…"],
  ["manual", "approved", "!"],
  ["canceled", "approved", "R✓"],
] as const)("pipeline %s and review %s give compact status %s", async (status, decision, expected) => {
  const exec = fixtureExec(mr({ head_pipeline: { status } }), [reviewer(decision)]);
  expect(await queryGitlabMr(exec, QUERY_OPTIONS)).toMatchObject({ status: expected });
});

test.each([
  [response([], { code: 1 }), response(APPROVAL), ""],
  [response([]), response(null, { stdout: "{" }), ""],
  [response([reviewer("requested_changes")]), response(null, { code: 1 }), "R×"],
])("partial review results keep the MR and pipeline", async (reviewers, approvals, review) => {
  const exec = vi
    .fn<WorkspaceExec>()
    .mockResolvedValueOnce(response(mr()))
    .mockResolvedValueOnce(reviewers)
    .mockResolvedValueOnce(approvals);
  expect(await queryGitlabMr(exec, QUERY_OPTIONS)).toMatchObject({ number: "42", pipeline: "✓", review });
});

function atByteLimit(value: unknown, limit: number, extraBytes = ""): WorkspaceExecResult {
  const result = response(value);
  const padding = limit - Buffer.byteLength(result.stdout);
  return { ...result, stderr: "é".repeat(Math.floor(padding / 2)) + " ".repeat(padding % 2) + extraBytes };
}

test("counts combined stdout and stderr as bytes, not characters, at each limit", async () => {
  const core = atByteLimit(mr(), 128 * 1024);
  const reviewers = atByteLimit([], 64 * 1024);
  const approvals = atByteLimit(APPROVAL, 64 * 1024);
  const cases = [
    [core, reviewers, approvals, "R✓"],
    [core, atByteLimit([], 64 * 1024, "!"), approvals, ""],
    [core, reviewers, atByteLimit(APPROVAL, 64 * 1024, "!"), ""],
    [atByteLimit(mr(), 128 * 1024, "!"), reviewers, approvals, undefined],
  ] as const;
  for (const [coreResult, reviewersResult, approvalsResult, review] of cases) {
    const exec = vi
      .fn<WorkspaceExec>()
      .mockResolvedValueOnce(coreResult)
      .mockResolvedValueOnce(reviewersResult)
      .mockResolvedValueOnce(approvalsResult);
    expect((await queryGitlabMr(exec, QUERY_OPTIONS))?.review).toBe(review);
    expect(exec).toHaveBeenCalledTimes(review === undefined ? 1 : 3);
  }
});

test("review GETs run in parallel within the same deadline and late review data is ignored", async () => {
  fakeClock();
  const core = Promise.withResolvers<WorkspaceExecResult>();
  const reviewers = Promise.withResolvers<WorkspaceExecResult>();
  const approvals = Promise.withResolvers<WorkspaceExecResult>();
  const exec = vi
    .fn<WorkspaceExec>()
    .mockReturnValueOnce(core.promise)
    .mockReturnValueOnce(reviewers.promise)
    .mockReturnValueOnce(approvals.promise);
  const snapshot = queryGitlabMr(exec, QUERY_OPTIONS);
  vi.advanceTimersByTime(4_000);
  core.resolve(response(mr()));
  await vi.advanceTimersByTimeAsync(0);
  expect(exec.mock.calls.map(([, , options]) => options.timeout)).toEqual([10_000, 6_000, 6_000]);
  reviewers.resolve(response([]));
  await vi.advanceTimersByTimeAsync(6_001);
  vi.setSystemTime(NOW - 60_000); // Wall-clock changes do not extend the subprocess deadline.
  approvals.resolve(response(APPROVAL));
  expect(await snapshot).toMatchObject({ number: "42", pipeline: "✓", review: "" });
});

test("ignores a core response after the deadline without starting review GETs", async () => {
  fakeClock();
  const core = Promise.withResolvers<WorkspaceExecResult>();
  const exec = vi.fn<WorkspaceExec>().mockReturnValueOnce(core.promise);
  const snapshot = queryGitlabMr(exec, QUERY_OPTIONS);
  vi.advanceTimersByTime(10_001);
  core.resolve(response(mr()));
  expect(await snapshot).toBeUndefined();
  expect(exec).toHaveBeenCalledTimes(1);
});

test.each(["before start", "during core", "during review"] as const)("honors abort %s", async (when) => {
  fakeClock();
  const controller = new AbortController();
  const deferred = Promise.withResolvers<WorkspaceExecResult>();
  const exec = vi.fn<WorkspaceExec>();
  if (when === "before start") controller.abort();
  if (when === "during review") exec.mockResolvedValueOnce(response(mr())).mockResolvedValueOnce(response([]));
  exec.mockReturnValueOnce(deferred.promise);
  const snapshot = queryGitlabMr(exec, { ...QUERY_OPTIONS, signal: controller.signal });
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  deferred.resolve(response(when === "during review" ? APPROVAL : mr()));
  expect(await snapshot).toBeUndefined();
  expect(exec).toHaveBeenCalledTimes(when === "before start" ? 0 : when === "during core" ? 1 : 3);
});

test.each([
  ["missing URL", undefined],
  ["relative URL", "group/repo/-/merge_requests/42"],
  ["non-HTTP protocol", "javascript:alert(1)"],
  ["URL credentials", "https://name:placeholder@gitlab.example.test/42"],
  ["OSC injection", `${URL}\x1b]8;;https://bad.example.test\x07`],
  ["C1 control injection", `${URL}\x9d8;;https://bad.example.test\x9c`],
  ["newline injection", `${URL}\nhttps://bad.example.test`],
  ["oversized URL", `${URL}/${"x".repeat(4_096)}`],
])("%s falls back to the plain IID", async (_name, web_url) => {
  setCapabilities({ ...CAPABILITIES, hyperlinks: true });
  expect(await queryGitlabMr(fixtureExec(mr({ web_url })), QUERY_OPTIONS)).toMatchObject({ link: "!42" });
});

test("custom TOML exposes every value and the footer preserves safe links within its width", async () => {
  const { config, diagnostics } = readConfig(`format = '$gitlab_mr'
[gitlab_mr]
disabled = false
symbol = 'MR: '
format = '[$symbol$number|$link|$state( $pipeline)( $review)( $status)]($style)'`);
  expect(diagnostics).toEqual([]);
  expect(reachableModuleRequirements(config).get("gitlab_mr")?.has("review")).toBe(true);
  setCapabilities({ ...CAPABILITIES, hyperlinks: true });
  const linked = await queryGitlabMr(fixtureExec(), QUERY_OPTIONS);
  expect(linked?.link).toBe(LINK);
  const rendered = renderStatusline(config, runtime(linked)).ansi;
  expect(rendered).toContain(LINK);
  expect(stripVTControlCharacters(rendered)).toBe("MR: 42|!42|open ✓ R✓ R✓");
  for (const width of [1, 2, 6]) {
    const lines = wrapFormattedStatusline(renderStatusline(config, runtime(linked), width).ansi, width);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
  }
  expect(wrapFormattedStatusline(renderStatusline(config, runtime(linked), 0).ansi, 0)).toEqual([]);

  setCapabilities({ ...CAPABILITIES, hyperlinks: false });
  const plain = await queryGitlabMr(fixtureExec(), QUERY_OPTIONS);
  expect(plain?.link).toBe("!42");
  expect(renderStatusline(config, runtime(plain)).ansi).not.toContain("\x1b]8;;");
});

test("catalog defaults keep gitlab_mr opt-in and put it directly after github_pr in $all", async () => {
  expect(MODULE_NAMES[MODULE_NAMES.indexOf("github_pr") + 1]).toBe("gitlab_mr");
  const module = MODULE_DEFINITIONS.find(({ name }) => name === "gitlab_mr");
  expect(module?.description).toContain("GitLab merge request");
  expect(module?.variables).toEqual(["symbol", "number", "link", "state", "pipeline", "review", "status"]);
  expect(module?.defaults).toEqual({
    format: "[ $symbol$link( · $status) ]($style)",
    symbol: "MR ",
    style: "bold yellow",
    disabled: true,
  });
  expect(BUILT_IN_CONFIG.format).not.toContain("$gitlab_mr");
  for (const preset of STARSHIP_PRESETS) expect(preset.rawDocument).not.toContain("gitlab_mr");

  const gitlabMr = await queryGitlabMr(fixtureExec(mr({ head_pipeline: null })), {
    ...QUERY_OPTIONS,
    needsReview: false,
  });
  const data = {
    ...runtime(gitlabMr),
    githubPr: { number: "7", link: "#7", state: "open" as const, checks: "✓1", review: "", status: "✓1" },
  };
  const defaultAll = readConfig(`format = '$all'`).config;
  expect(reachableModuleRequirements(defaultAll).has("gitlab_mr")).toBe(false);
  expect(stripVTControlCharacters(renderStatusline(defaultAll, data).ansi)).not.toContain("MR !42");

  const allEnabled = readConfig(`format = '$all'\n[gitlab_mr]\ndisabled = false`).config;
  expect(reachableModuleRequirements(allEnabled).get("gitlab_mr")).toEqual(new Set(["symbol", "link", "status"]));
  expect(stripVTControlCharacters(renderStatusline(allEnabled, data).ansi)).toContain("PR #7 · ✓1  MR !42 ");
  const findGitlab = (state: StarshipRuntimeSnapshot) =>
    inspectStatuslineModules(allEnabled, state).modules.find(({ name }) => name === "gitlab_mr");
  expect(findGitlab(data)).toMatchObject({ state: "Showing", reachable: true, preview: " MR !42 " });
  expect(findGitlab(runtime())).toMatchObject({ state: "Empty", reachable: true, preview: "" });
});

test("only reachable module formats contribute review requirements and GitHub variables are not accepted", async () => {
  const enabled = `[gitlab_mr]\ndisabled = false\nformat = '$number($checks)'`;
  expect(reachableModuleRequirements(readConfig(`format = '$git_branch'\n${enabled}`).config).has("gitlab_mr")).toBe(
    false,
  );
  const { config, diagnostics } = readConfig(`format = '($gitlab_mr)'\n${enabled}\nhost = 'wrong.example.test'`);
  expect(diagnostics.map(({ path }) => path)).toEqual(["gitlab_mr.host", "gitlab_mr.format"]);
  const requirements = reachableModuleRequirements(config).get("gitlab_mr");
  expect(requirements).toBeDefined();
  expect(requirements?.has("review")).toBe(false);
  expect(requirements?.has("status")).toBe(false);
  expect(renderStatusline(config, runtime(await queryGitlabMr(fixtureExec(), QUERY_OPTIONS))).ansi).toBe("42");
});
