import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stripVTControlCharacters } from "node:util";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, test, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import type { StarshipCommandOptions } from "../src/commands.js";
import { nativeFooterConfig, validateConfigDocument } from "../src/config.js";
import type { WorkspaceExec } from "../src/runtime/workspace.js";

let commandOptions: StarshipCommandOptions | undefined;
vi.mock("../src/commands.js", () => ({
  handleStarshipCommand: async (_args: string, _ctx: unknown, options: StarshipCommandOptions) => {
    commandOptions = options;
  },
}));

const collectorReaders = [
  ["../src/modules/git/runtime.js", "readGitSnapshot"],
  ["../src/runtime/github-pr.js", "queryGithubPr"],
  ["../src/runtime/gitlab-mr.js", "queryGitlabMr"],
] as const;
type CollectorReader = (typeof collectorReaders)[number][1];

function trackCollectorImports(release = Promise.resolve()) {
  const allStarted = Promise.withResolvers<void>();
  const imported = vi.fn<(reader: CollectorReader) => void>(() => {
    if (imported.mock.calls.length === collectorReaders.length) allStarted.resolve();
  });
  const read = vi.fn<(reader: CollectorReader) => void>();
  for (const [path, reader] of collectorReaders) {
    vi.doMock(path, async (original) => {
      imported(reader);
      await release;
      const module = await original<Record<CollectorReader, (...args: unknown[]) => unknown>>();
      return {
        ...module,
        [reader]: (...args: unknown[]) => {
          read(reader);
          return module[reader](...args);
        },
      };
    });
  }
  return { imported, read, allStarted: allStarted.promise };
}

const roots: string[] = [];
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
afterEach(() => {
  for (const [path] of collectorReaders) vi.doUnmock(path);
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function setup(document?: string, mode: ExtensionContext["mode"] = "tui") {
  const root = mkdtempSync(join(tmpdir(), "starship-native-runtime-"));
  roots.push(root);
  process.env.PI_CODING_AGENT_DIR = root;
  const path = join(root, "pi-starship.toml");
  if (document !== undefined) writeFileSync(path, document);
  vi.resetModules();
  commandOptions = undefined;
  const { default: piStarship } = await import("../src/pi-starship.js");
  const mock = createMockPi();
  const failure = { stdout: "", stderr: "", code: 1, killed: false, truncated: false };
  const exec = vi.fn<WorkspaceExec>(async () => failure);
  const gitlabMrExec = vi.fn<WorkspaceExec>(async () => failure);
  piStarship(mock.pi, { gitExec: exec, githubPrExec: exec, gitlabMrExec });
  const context = createMockContext({ mode, cwd: root });
  const emit = async (name: string, ctx = context.ctx) => {
    for (const handler of mock.events.get(name) ?? []) await handler({}, ctx);
  };
  await emit("session_start");
  await mock.commands.get("starship")?.handler("status", context.ctx);
  return { root, path, mock, context, emit, exec, gitlabMrExec, options: capturedOptions() };
}

function capturedOptions(): StarshipCommandOptions {
  assert.ok(commandOptions);
  return commandOptions;
}

function mount(context: ReturnType<typeof createMockContext>) {
  const unsubscribe = vi.fn();
  let branchChange: (() => void) | undefined;
  const factory = context.footer as NonNullable<Parameters<ExtensionContext["ui"]["setFooter"]>[0]>;
  const requestRender = vi.fn();
  const component = factory(
    { requestRender } as never,
    { colors: {} } as never,
    {
      getGitBranch: () => null,
      getExtensionStatuses: () => new Map(),
      onBranchChange: (callback: () => void) => {
        branchChange = callback;
        return unsubscribe;
      },
    } as never,
  );
  return {
    component,
    unsubscribe,
    requestRender,
    branchChange: () => branchChange?.(),
    text: () => stripVTControlCharacters(component.render(80).join("\n")).trim(),
  };
}

const custom = () => validateConfigDocument("preset.toml", "format = 'custom footer'\n");

test("missing settings retain the native footer without timers, collectors, or file creation", async () => {
  vi.useFakeTimers();
  const state = await setup();
  assert.equal(state.context.footer, undefined);
  assert.equal(state.exec.mock.calls.length, 0);
  assert.equal(vi.getTimerCount(), 0);
  assert.equal(existsSync(state.path), false);
  await state.emit("agent_end");
  await state.emit("session_tree");
  assert.equal(vi.getTimerCount(), 0);
  assert.equal(state.exec.mock.calls.length, 0);
  await state.emit("session_shutdown");
  await state.emit("session_shutdown");
});

for (const nativeState of ["missing", "restored"] as const) {
  for (const format of ["preview only", "$git_branch$github_pr$python"] as const) {
    test(`${nativeState} settings preview ${format} without collectors until apply`, async () => {
      vi.useFakeTimers();
      const state = await setup(nativeState === "restored" ? "format = 'saved footer'\n" : undefined);
      if (nativeState === "restored") state.options.apply(nativeFooterConfig(state.path), state.context.ctx);
      const workspace = await import("../src/runtime/workspace.js");
      const collect = vi.spyOn(workspace, "collectWorkspaceSnapshot").mockResolvedValue({ modules: {} });
      const execCalls = state.exec.mock.calls.length;
      const candidate = validateConfigDocument(state.path, `format = '${format}'\n`);
      state.options.preview?.(candidate, state.context.ctx);
      const preview = mount(state.context);
      assert.ok(preview.component.render(80).length > 0);
      preview.branchChange();
      await state.emit("agent_end");
      await state.emit("turn_end");
      await vi.advanceTimersByTimeAsync(120_000);
      assert.equal(typeof state.context.footer, "function");
      assert.equal(preview.unsubscribe.mock.calls.length, 0);
      assert.equal(state.exec.mock.calls.length, execCalls);
      assert.equal(collect.mock.calls.length, 0);
      assert.equal(vi.getTimerCount(), 0);
      assert.equal(state.options.getLoaded().rawDocument, undefined);

      // Applying the visible candidate must enable collectors without reload.
      state.options.apply(candidate, state.context.ctx);
      const applied = mount(state.context);
      await vi.dynamicImportSettled();
      assert.ok(collect.mock.calls.length > 0);
      assert.ok(vi.getTimerCount() > 0);
      if (format.includes("git_branch")) assert.ok(state.exec.mock.calls.length > execCalls);
      else assert.equal(state.exec.mock.calls.length, execCalls);
      assert.equal(preview.unsubscribe.mock.calls.length, 1);
      state.options.preview?.(undefined, state.context.ctx);
      assert.equal(typeof state.context.footer, "function");
      await state.emit("session_shutdown");
      assert.equal(applied.unsubscribe.mock.calls.length, 1);
      assert.equal(vi.getTimerCount(), 0);
    });
  }
}

test("session tree closes a native-mode preview without starting collectors", async () => {
  vi.useFakeTimers();
  const state = await setup();
  state.options.preview?.(custom(), state.context.ctx);
  const preview = mount(state.context);
  await state.emit("session_tree");
  assert.equal(preview.unsubscribe.mock.calls.length, 1);
  assert.equal(state.context.footer, undefined);
  await vi.advanceTimersByTimeAsync(120_000);
  assert.equal(state.exec.mock.calls.length, 0);
  assert.equal(vi.getTimerCount(), 0);
  await state.emit("session_shutdown");
});

test("invalid settings still install the custom fallback and warn", async () => {
  const state = await setup("format = [\n");
  assert.equal(typeof state.context.footer, "function");
  assert.equal(state.context.notifications.length, 1);
  await state.emit("session_shutdown");
});

test("native restore releases footer resources and permits a later preset without invalidating the menu", async () => {
  vi.useFakeTimers();
  const state = await setup();
  const owner = state.options.getMenuOwner?.();
  state.options.apply(custom(), state.context.ctx);
  const mounted = mount(state.context);
  assert.ok(vi.getTimerCount() > 0);
  state.options.apply(nativeFooterConfig(state.path), state.context.ctx);
  assert.equal(state.context.footer, undefined);
  assert.equal(mounted.unsubscribe.mock.calls.length, 1);
  assert.equal(vi.getTimerCount(), 0);
  mounted.branchChange();
  mounted.component.dispose?.();
  assert.equal(vi.getTimerCount(), 0);
  assert.equal(owner?.isCurrent(), true);
  state.options.apply(custom(), state.context.ctx);
  const replacement = mount(state.context);
  assert.deepEqual(replacement.component.render(80), ["custom footer"]);
  await state.emit("session_shutdown");
  assert.equal(replacement.unsubscribe.mock.calls.length, 1);
  assert.equal(vi.getTimerCount(), 0);
});

test("preview cancellation returns to native and shutdown rejects stale preview or apply", async () => {
  vi.useFakeTimers();
  const state = await setup();
  state.options.preview?.(custom(), state.context.ctx);
  const preview = mount(state.context);
  assert.deepEqual(preview.component.render(80), ["custom footer"]);
  state.options.preview?.(undefined, state.context.ctx);
  assert.equal(state.context.footer, undefined);
  assert.equal(preview.unsubscribe.mock.calls.length, 1);
  assert.equal(vi.getTimerCount(), 0);
  state.options.preview?.(custom(), state.context.ctx);
  const pending = mount(state.context);
  await state.emit("session_shutdown");
  state.options.preview?.(custom(), state.context.ctx);
  assert.equal(state.context.footer, undefined);
  assert.throws(() => state.options.apply(custom(), state.context.ctx), /replaced/u);
  assert.equal(pending.unsubscribe.mock.calls.length, 1);
  assert.equal(vi.getTimerCount(), 0);
});

test("session replacement releases preview resources and ignores its stale cancellation", async () => {
  vi.useFakeTimers();
  const state = await setup();
  state.options.preview?.(custom(), state.context.ctx);
  const preview = mount(state.context);
  const replacement = createMockContext({ mode: "tui", hasUI: true });
  await state.emit("session_start", replacement.ctx);
  assert.equal(preview.unsubscribe.mock.calls.length, 1);
  assert.equal(state.context.footer, undefined);
  assert.equal(replacement.footer, undefined);
  state.options.preview?.(undefined, state.context.ctx);
  state.options.apply(custom(), replacement.ctx);
  const mounted = mount(replacement);
  state.options.preview?.(undefined, state.context.ctx);
  assert.equal(typeof replacement.footer, "function");
  await state.emit("session_shutdown", replacement.ctx);
  assert.equal(mounted.unsubscribe.mock.calls.length, 1);
  assert.equal(vi.getTimerCount(), 0);
});

test("native restore aborts pending collectors and rejects late publication", async () => {
  vi.useFakeTimers();
  const state = await setup();
  let resolve: ((value: Awaited<ReturnType<WorkspaceExec>>) => void) | undefined;
  const pending = new Promise<Awaited<ReturnType<WorkspaceExec>>>((done) => {
    resolve = done;
  });
  const signals: AbortSignal[] = [];
  state.exec.mockImplementation(async (_command, _args, options) => {
    if (options.signal) signals.push(options.signal);
    return pending;
  });
  state.options.apply(validateConfigDocument(state.path, "format = '$github_pr$git_branch'\n"), state.context.ctx);
  const mounted = mount(state.context);
  await vi.dynamicImportSettled();
  assert.ok(signals.length >= 2);
  state.options.apply(nativeFooterConfig(state.path), state.context.ctx);
  assert.ok(signals.every((signal) => signal.aborted));
  resolve?.({ stdout: "", stderr: "", code: 1, killed: false, truncated: false });
  await pending;
  await Promise.resolve();
  mounted.branchChange();
  assert.equal(state.context.footer, undefined);
  assert.equal(vi.getTimerCount(), 0);
  await state.emit("session_shutdown");
});

const mrSettings = "[gitlab_mr]\ndisabled = false\n";
const mrDocument = `format = '$gitlab_mr'\n${mrSettings}`;
const mrLinkOnly = `${mrDocument}format = '$link'\n`;

function result(value: unknown): Awaited<ReturnType<WorkspaceExec>> {
  return { stdout: JSON.stringify(value), stderr: "", code: 0, killed: false, truncated: false };
}

function mrResult(iid: number, fields: Record<string, unknown> = {}) {
  return result({ iid, state: "opened", draft: false, head_pipeline: { status: "success" }, ...fields });
}

const vcsFormat = "format = 'ready $git_branch $github_pr $gitlab_mr'\n";
const vcsDocument = `${vcsFormat}${mrSettings}`;

const prResult = result({
  number: 7,
  isDraft: false,
  url: "https://github.com/example/fixture/pull/7",
  state: "OPEN",
  statusCheckRollup: [],
});

test.each([
  ["enabled but unreachable", `format = 'ready'\n${mrSettings}`, "tui"],
  [
    "explicitly disabled",
    `${vcsFormat}[git_branch]\ndisabled = true\n[github_pr]\ndisabled = true\n[gitlab_mr]\ndisabled = true\n`,
    "tui",
  ],
  ["non-TUI", vcsDocument, "rpc"],
] as const)("collectors stay unloaded when %s, even during a preview", async (_label, document, mode) => {
  vi.useFakeTimers();
  const readers = trackCollectorImports();
  const state = await setup(document, mode);
  try {
    state.options.preview?.(validateConfigDocument(state.path, vcsDocument), state.context.ctx);
    if (mode === "tui") {
      const footer = mount(state.context);
      assert.equal(footer.text(), "ready");
      footer.branchChange();
    }
    await state.emit("agent_end");
    await vi.advanceTimersByTimeAsync(120_000);
    await vi.dynamicImportSettled();
    assert.deepEqual(readers.imported.mock.calls, []);
    assert.deepEqual(state.exec.mock.calls, []);
    assert.deepEqual(state.gitlabMrExec.mock.calls, []);
  } finally {
    await state.emit("session_shutdown");
  }
});

test.each([
  ["$git_branch", "readGitSnapshot", "ready  🌿 fixture"],
  ["$github_pr", "queryGithubPr", "ready  PR #7 · -"],
  ["$gitlab_mr", "queryGitlabMr", "ready  MR !42 · ✓"],
] as const)("only %s loads its reader and publishes the first refresh", async (format, reader, expected) => {
  const readers = trackCollectorImports();
  const state = await setup();
  try {
    state.exec.mockImplementation(async (command, args) => {
      if (command.startsWith("gh")) return prResult;
      if (args.includes("status")) return { ...result(null), stdout: "# branch.head fixture\n" };
      return { ...result(null), code: 1 };
    });
    state.gitlabMrExec.mockResolvedValue(mrResult(42));
    state.options.apply(
      validateConfigDocument(state.path, `format = 'ready ${format}'\n${mrSettings}`),
      state.context.ctx,
    );
    const footer = mount(state.context);
    assert.equal(footer.text(), "ready");
    await vi.dynamicImportSettled();
    assert.deepEqual(readers.imported.mock.calls, [[reader]]);
    assert.deepEqual(readers.read.mock.calls, [[reader]]);
    assert.ok(footer.requestRender.mock.calls.length > 0);
    assert.equal(footer.text(), expected);
  } finally {
    await state.emit("session_shutdown");
  }
});

test("a rejected reader import leaves the footer and other readers usable", async () => {
  const state = await setup();
  vi.doMock("../src/runtime/gitlab-mr.js", () => {
    throw new Error("unavailable reader");
  });
  try {
    state.exec.mockResolvedValue(prResult);
    state.options.apply(
      validateConfigDocument(state.path, `format = 'ready $github_pr $gitlab_mr'\n${mrSettings}`),
      state.context.ctx,
    );
    const footer = mount(state.context);
    await vi.dynamicImportSettled();
    assert.equal(footer.text(), "ready  PR #7 · -");
    assert.equal(state.gitlabMrExec.mock.calls.length, 0);
  } finally {
    await state.emit("session_shutdown");
  }
});

test.each(["settings", "disposal", "replacement", "shutdown"] as const)(
  "%s cancels all collectors while their imports are pending",
  async (boundary) => {
    vi.useFakeTimers();
    const release = Promise.withResolvers<void>();
    const state = await setup();
    const readers = trackCollectorImports(release.promise);
    const replacement = createMockContext({ mode: "tui", cwd: state.root });
    try {
      state.options.apply(validateConfigDocument(state.path, vcsDocument), state.context.ctx);
      const footer = mount(state.context);
      assert.equal(footer.text(), "ready");
      await readers.allStarted;

      if (boundary === "settings") state.options.apply(custom(), state.context.ctx);
      else if (boundary === "disposal") footer.component.dispose?.();
      else if (boundary === "replacement") await state.emit("session_start", replacement.ctx);
      else await state.emit("session_shutdown");

      release.resolve();
      await vi.dynamicImportSettled();
      assert.deepEqual(readers.read.mock.calls, []);
      assert.equal(footer.text(), boundary === "settings" ? "custom footer" : "");
    } finally {
      release.resolve();
      await state.emit("session_shutdown", boundary === "replacement" ? replacement.ctx : state.context.ctx);
    }
    assert.equal(vi.getTimerCount(), 0);
  },
);

test.each([
  ["native", undefined, "tui"],
  ["disabled by default in $all", "format = '$all'\n[github_pr]\ndisabled = true\n", "tui"],
  ["enabled but unreachable", "format = '$model'\n[gitlab_mr]\ndisabled = false\n", "tui"],
  ["print", mrDocument, "print"],
  ["JSON", mrDocument, "json"],
  ["RPC", mrDocument, "rpc"],
] as const)("GitLab collection stays off in %s", async (_label, document, mode) => {
  vi.useFakeTimers();
  const state = await setup(document, mode);
  await state.emit("agent_end");
  await vi.advanceTimersByTimeAsync(120_000);
  assert.equal(state.gitlabMrExec.mock.calls.length, 0);
  await state.emit("session_shutdown");
  assert.equal(vi.getTimerCount(), 0);
});

test("only applying a GitLab preview starts its collector, and disabling stops it", async () => {
  vi.useFakeTimers();
  const state = await setup();
  const draft = validateConfigDocument(state.path, `format = 'preview $gitlab_mr'\n${mrSettings}`);
  state.gitlabMrExec.mockResolvedValue(mrResult(42));
  state.options.preview?.(draft, state.context.ctx);
  const preview = mount(state.context);
  assert.equal(preview.text(), "preview");
  assert.equal(
    state.options.getInspection?.()?.modules.find((module) => module.name === "gitlab_mr")?.state,
    "Disabled",
  );
  preview.branchChange();
  await state.emit("agent_end");
  await vi.advanceTimersByTimeAsync(60_000);
  assert.equal(state.gitlabMrExec.mock.calls.length, 0);

  state.options.apply(draft, state.context.ctx);
  const footer = mount(state.context);
  await vi.dynamicImportSettled();
  assert.match(footer.text(), /preview.*MR !42 · ✓/u);
  assert.equal(preview.unsubscribe.mock.calls.length, 1);
  assert.equal(state.gitlabMrExec.mock.calls.length, 1);

  state.options.apply(validateConfigDocument(state.path, "format = 'disabled $gitlab_mr'\n"), state.context.ctx);
  assert.equal(footer.text(), "disabled");
  await state.emit("agent_end");
  await vi.advanceTimersByTimeAsync(120_000);
  assert.equal(state.gitlabMrExec.mock.calls.length, 1);
  await state.emit("session_shutdown");
  assert.equal(vi.getTimerCount(), 0);
});

test("GitLab and GitHub refresh independently, coalesce refreshes, and clear old branch data", async () => {
  vi.useFakeTimers();
  const state = await setup();
  const stale = Promise.withResolvers<Awaited<ReturnType<WorkspaceExec>>>();
  state.gitlabMrExec
    .mockResolvedValueOnce(mrResult(42))
    .mockImplementationOnce(() => stale.promise)
    .mockResolvedValue(mrResult(85));
  state.exec.mockResolvedValue(prResult);
  state.options.apply(
    validateConfigDocument(state.path, mrLinkOnly.replace("$gitlab_mr", "$github_pr$gitlab_mr")),
    state.context.ctx,
  );
  const footer = mount(state.context);
  await vi.dynamicImportSettled();
  assert.match(footer.text(), /PR #7.*!42/u);

  await state.emit("agent_end");
  await state.emit("agent_end");
  await vi.advanceTimersByTimeAsync(60_000);
  await vi.dynamicImportSettled();
  assert.equal(state.gitlabMrExec.mock.calls.length, 2);
  const staleCall = state.gitlabMrExec.mock.calls[1]?.[2];
  assert.ok(staleCall?.signal && !staleCall.signal.aborted);
  footer.branchChange();
  assert.equal(footer.text(), "");
  assert.equal(staleCall.signal.aborted, true);
  stale.resolve(mrResult(999));
  await vi.dynamicImportSettled();
  assert.equal(state.gitlabMrExec.mock.calls.length, 3);
  assert.match(footer.text(), /PR #7.*!85/u);
  assert.doesNotMatch(footer.text(), /!999/u);

  footer.requestRender.mockClear();
  await vi.advanceTimersByTimeAsync(60_000);
  await vi.dynamicImportSettled();
  assert.equal(state.gitlabMrExec.mock.calls.length, 4);
  assert.equal(footer.requestRender.mock.calls.length, 0);
  assert.ok(state.gitlabMrExec.mock.calls.every(([, args]) => args.join(" ") === "mr view --output json"));
  await state.emit("session_shutdown");
});

test.each(["settings", "disposal", "replacement", "shutdown"] as const)(
  "GitLab review enrichment is released on %s and cannot publish late",
  async (boundary) => {
    vi.useFakeTimers();
    const state = await setup();
    const pending = Promise.withResolvers<Awaited<ReturnType<WorkspaceExec>>>();
    state.gitlabMrExec.mockImplementation((_command, args) =>
      args[0] === "mr" ? Promise.resolve(mrResult(42, { target_project_id: 100 })) : pending.promise,
    );
    state.options.apply(validateConfigDocument(state.path, mrDocument), state.context.ctx);
    const footer = mount(state.context);
    await vi.dynamicImportSettled();
    const requests = state.gitlabMrExec.mock.calls;
    assert.equal(requests.length, 3);
    assert.equal(requests[1]?.[2].signal, requests[2]?.[2].signal);
    assert.equal(requests[1]?.[2].signal?.aborted, false);

    const replacement = createMockContext({ mode: "tui", cwd: state.root });
    if (boundary === "settings")
      state.options.apply(validateConfigDocument(state.path, "format = 'local only'\n"), state.context.ctx);
    else if (boundary === "disposal") footer.component.dispose?.();
    else if (boundary === "replacement") await state.emit("session_start", replacement.ctx);
    else await state.emit("session_shutdown");

    assert.ok(requests.every(([, , options]) => options.signal?.aborted));
    await vi.advanceTimersByTimeAsync(0);
    const renders = footer.requestRender.mock.calls.length;
    pending.resolve(result([{ user: { id: 7 }, state: "requested_changes" }]));
    await vi.advanceTimersByTimeAsync(120_000);
    assert.doesNotMatch(footer.text(), /!42|R×/u);
    assert.equal(footer.requestRender.mock.calls.length, renders);
    assert.equal(requests.length, 3);
    await state.emit("session_shutdown", boundary === "replacement" ? replacement.ctx : state.context.ctx);
    assert.equal(vi.getTimerCount(), 0);
  },
);

test("a terminal MR disappears at expiry before the next scheduled query", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-02T00:00:00Z"));
  const state = await setup();
  state.gitlabMrExec.mockResolvedValue(mrResult(42, { state: "merged", merged_at: "2026-01-01T00:00:01Z" }));
  state.options.apply(validateConfigDocument(state.path, mrDocument), state.context.ctx);
  const footer = mount(state.context);
  await vi.dynamicImportSettled();
  await vi.advanceTimersByTimeAsync(999);
  assert.equal(footer.text(), "MR !42 · M");
  footer.requestRender.mockClear();
  await vi.advanceTimersByTimeAsync(1);
  assert.equal(footer.text(), "");
  assert.equal(footer.requestRender.mock.calls.length, 1);
  assert.equal(state.gitlabMrExec.mock.calls.length, 1);
  await state.emit("session_shutdown");
  assert.equal(vi.getTimerCount(), 0);
});
