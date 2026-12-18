import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { createTuiHarness } from "@narumitw/pi-tui-kit/testing";
import { expect, test } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { searchProjectContents } from "../src/content-search.js";
import { registerFileContext } from "../src/context-service.js";
import { createPreviewQuote, loadProjectTextFile } from "../src/file-context.js";
import { FileQuoteExplorer, type FileQuoteExplorerResult } from "../src/file-context-explorer.js";
import { createGitContext } from "../src/git-context.js";

const execFileAsync = promisify(execFile);

async function withGitProject(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), "pi-file-context-git-test-"));
  try {
    await git(root, "init", "-b", "main");
    await git(root, "config", "user.name", "Test User");
    await git(root, "config", "user.email", "test@example.com");
    await writeFile(join(root, "tracked.ts"), "one\ntwo\nthree\n");
    await writeFile(join(root, "staged.ts"), "initial\n");
    await git(root, "add", ".");
    await git(root, "commit", "-m", "initial snapshot");
    await run(root);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync("git", args, { cwd, encoding: "utf8" });
  return stdout.trim();
}

async function preview(root: string, path: string) {
  const gitContext = await createGitContext(root);
  assert.ok(gitContext);
  const ui = createTuiHarness({ width: 120, rows: 26 });
  const result = ui.custom<FileQuoteExplorerResult | undefined>(
    (tui, theme, keybindings, done) =>
      new FileQuoteExplorer({
        tui,
        theme,
        keybindings,
        done,
        gitContext,
        files: [path],
        loadFile: (path, signal) => loadProjectTextFile(root, path, { signal }),
      }),
  );
  const see = (text: string) => expect.poll(() => ui.render().join("\n"), { interval: 5 }).toContain(text);
  const enter = () => ui.press("tui.select.confirm");
  await ui.waitForOpen();
  ui.type(path);
  enter();
  await see("Enter add");
  return { ui, see, enter, result };
}

test("treats bracketed filenames literally in status, history and the attached diff", async () => {
  await withGitProject(async (root) => {
    const path = "[id].ts";
    await writeFile(join(root, path), "selected\n");
    await writeFile(join(root, "i.ts"), "sibling\n");
    await git(root, "add", ".");
    await git(root, "commit", "-m", "add two files");
    await writeFile(join(root, "i.ts"), "sibling commit\n");
    await git(root, "commit", "-am", "only sibling");
    await writeFile(join(root, "i.ts"), "unrelated\n");
    const context = await createGitContext(root);
    assert.ok(context);
    assert.deepEqual((await context.getFileContext(path)).hunks, []);
    assert.deepEqual(
      (await context.getHistory(path)).map((entry) => entry.summary),
      ["add two files"],
    );
    await writeFile(join(root, path), "changed\n");
    const { ui, enter, result } = await preview(root, path);
    ui.send("d");
    enter();
    expect(await result).toMatchObject({
      kind: "quote",
      quote: {
        path,
        text: "@@ -1 +1 @@\n-selected\n+changed",
        git: { source: "git_diff", blob: await git(root, "rev-parse", `HEAD:${path}`) },
      },
    });
  });
});

test("keeps the diff open while busy and queues its original text once on retry", async () => {
  await withGitProject(async (root) => {
    const path = join(root, "tracked.ts");
    await writeFile(path, "first change\n");
    const mock = createMockPi();
    const service = await registerFileContext(mock.pi, {
      settingsPath: join(root, "context.json"),
      discoverFiles: async () => ["tracked.ts"],
    });
    const tui = createTuiHarness();
    let idle = false;
    const { ctx } = createMockContext({ mode: "tui", cwd: root, custom: tui.custom, isIdle: () => idle });
    await mock.events.get("session_start")?.[0]({}, ctx);
    try {
      const running = service.browse(ctx);
      const screen = () => (tui.isOpen ? tui.render().join("\n") : "");
      await expect.poll(screen).toContain("File Context · files");
      tui.press("tui.select.confirm");
      await expect.poll(screen).toContain("Enter add");
      tui.send("d");
      tui.press("tui.select.confirm");
      expect(screen()).toContain("Wait until Pi is idle");
      expect(service.getState(ctx).quotes).toEqual([]);
      await writeFile(path, "second change\n");
      idle = true;
      tui.press("tui.select.confirm");
      await running;
      expect(service.getState(ctx).quotes).toMatchObject([
        { path: "tracked.ts", text: expect.stringContaining("+first change"), git: { source: "git_diff" } },
      ]);
    } finally {
      tui.dispose();
      await mock.events.get("session_shutdown")?.[0]({}, ctx);
    }
  });
});

test.runIf(process.platform !== "win32")(
  "keeps POSIX backslashes distinct from directory separators throughout selection",
  async () => {
    await withGitProject(async (root) => {
      await mkdir(join(root, "src"));
      const paths = [String.raw`src\note.txt`, "src/note.txt"];
      for (const path of paths) await writeFile(join(root, path), `original ${path}\n`);
      await git(root, "add", ".");
      await git(root, "commit", "-m", "different names");
      await writeFile(join(root, paths[0]), "changed\n");
      const context = await createGitContext(root);
      assert.ok(context);
      assert.deepEqual([...context.statuses.keys()], [paths[0]]);
      const load = (path: string) => loadProjectTextFile(root, path);
      const { matches } = await searchProjectContents(paths, load, "e");
      assert.deepEqual(
        matches.map((match) => match.path),
        paths,
      );
      for (const match of matches) {
        const file = await load(match.path);
        const gitFile = await context.getFileContext(match.path);
        const quote = createPreviewQuote(file, 0, 0, context.project, gitFile);
        assert.equal(quote.path, match.path);
        assert.equal(quote.text, match.line);
        assert.equal(quote.git?.blob, await git(root, "rev-parse", `HEAD:${match.path}`));
        assert.deepEqual((await context.loadRevision(match.path, "HEAD")).lines, [`original ${match.path}`]);
      }
    });
  },
);

test("keeps nested history, blame and repeated revision lookups on the selected path across renames", async () => {
  await withGitProject(async (root) => {
    const cwd = join(root, "pkg");
    await mkdir(join(cwd, "pkg"), { recursive: true });
    await writeFile(join(cwd, "old.ts"), "original\n");
    await git(root, "add", ".");
    await git(root, "commit", "-m", "original author");
    const first = await git(root, "rev-parse", "HEAD");
    await git(root, "mv", "pkg/old.ts", "pkg/note.ts");
    await writeFile(join(cwd, "pkg", "note.ts"), "decoy\n");
    await git(root, "add", ".");
    await git(root, "commit", "-m", "rename note");
    await writeFile(join(cwd, "note.ts"), "worktree\n");
    const { ui, see, enter, result } = await preview(cwd, "note.ts");
    ui.send("h");
    await see("rename note");
    enter();
    await see("historical");
    assert.doesNotMatch(ui.render().join("\n"), /\+1 │ original/u);
    ui.send("b");
    await see("original author");
    ui.send("r");
    ui.type("HEAD");
    enter();
    await see("HEAD@");
    assert.match(ui.render().join("\n"), /original/u);
    ui.send("h");
    await see("rename note");
    ui.press("tui.select.down");
    enter();
    await see("historical");
    enter();
    expect(await result).toMatchObject({
      kind: "quote",
      quote: {
        path: "old.ts",
        text: "original",
        git: { revision: first, source: "revision", blob: await git(root, "rev-parse", `${first}:pkg/old.ts`) },
      },
    });
  });
});

test("keeps pre-move history outside a nested project separate from worktree paths", async () => {
  await withGitProject(async (root) => {
    const cwd = join(root, "pkg");
    await mkdir(cwd);
    await git(root, "mv", "tracked.ts", "pkg/note.ts");
    await git(root, "commit", "-m", "move into project");
    const context = await createGitContext(cwd);
    assert.ok(context);
    const [, old] = await context.getHistory("note.ts");
    const file = await context.loadRevision("note.ts", old.commit, old.path);
    assert.equal(file.path, "../tracked.ts");
    assert.equal(file.repositoryPath, "tracked.ts");
    assert.equal((await context.getBlame(file, 1))?.commit, old.commit);
    assert.equal((await context.getHistory(file))[0].commit, old.commit);
    assert.deepEqual(await context.loadRevision(file, old.commit), file);
    await assert.rejects(context.getFileContext(file.path), /outside the project/);
    await assert.rejects(context.loadRevision(file, old.commit, "../outside.ts"), /outside the repository/);
  });
});

test("counts added increment expressions as content, not file headers", async () => {
  await withGitProject(async (root) => {
    await writeFile(join(root, "tracked.ts"), "one\n++counter;\nnext();\nthree\n");
    const context = await createGitContext(root);
    assert.ok(context);
    assert.deepEqual((await context.getFileContext("tracked.ts")).hunks[0].changedLines, [2, 3]);
    const { ui, enter, result } = await preview(root, "tracked.ts");
    ui.send("]");
    enter();
    expect(await result).toMatchObject({ quote: { startLine: 2, endLine: 3, text: "++counter;\nnext();" } });
  });
});

test("selects the hunk start for a deletion without additions", async () => {
  await withGitProject(async (root) => {
    await writeFile(join(root, "tracked.ts"), "one\nthree\n");
    const { ui, enter, result } = await preview(root, "tracked.ts");
    ui.send("]");
    enter();
    expect(await result).toMatchObject({ quote: { startLine: 1, endLine: 1, text: "one" } });
  });
});

test("navigates a large hunk and lets the user shorten an over-limit selection", async () => {
  await withGitProject(async (root) => {
    await writeFile(join(root, "tracked.ts"), "x\n".repeat(150_000));
    const { ui, see, enter, result } = await preview(root, "tracked.ts");
    for (const key of ["]", "["]) {
      ui.send(key);
      await see("Lines 1-150000");
    }
    enter();
    await see("exceeds 500 lines");
    ui.send(" ");
    enter();
    expect(await result).toMatchObject({ quote: { startLine: 150_000, endLine: 150_000, text: "x" } });
  });
});

test("captures deterministic repository identity and staged, unstaged, and untracked status", async () => {
  await withGitProject(async (root) => {
    await writeFile(join(root, "tracked.ts"), "one\nchanged\nthree\n");
    await writeFile(join(root, "staged.ts"), "staged change\n");
    await git(root, "add", "staged.ts");
    await writeFile(join(root, "untracked.ts"), "new\n");
    await writeFile(join(root, ".gitignore"), "ignored.ts\n");
    await writeFile(join(root, "ignored.ts"), "ignored\n");

    const context = await createGitContext(root);
    assert.ok(context);
    assert.equal(context.project.branch, "main");
    assert.match(context.project.head, /^[0-9a-f]{40}$/);
    assert.equal(context.project.dirty, true);
    assert.deepEqual(context.statuses.get("tracked.ts"), {
      code: " M",
      label: "modified (unstaged)",
      staged: false,
      unstaged: true,
      untracked: false,
      ignored: false,
      conflicted: false,
    });
    assert.equal(context.statuses.get("staged.ts")?.label, "modified (staged)");
    assert.equal(context.statuses.get("untracked.ts")?.label, "untracked");
    assert.equal(context.statuses.get("ignored.ts")?.label, "ignored");
    const fileContext = await context.getFileContext("tracked.ts");
    assert.equal(fileContext.hunks.length, 1);
    assert.deepEqual(fileContext.hunks[0]?.changedLines, [2]);
    assert.ok(fileContext.hunks[0]?.lines.includes("+changed"));
  });
});

test("refreshes file and repository status when a preview is reloaded", async () => {
  await withGitProject(async (root) => {
    const context = await createGitContext(root);
    assert.ok(context);
    assert.equal(context.project.dirty, false);
    assert.equal(context.statuses.get("tracked.ts"), undefined);
    await writeFile(join(root, "tracked.ts"), "edited\ntwo\nthree\n");
    const fileContext = await context.refreshFileContext("tracked.ts");
    assert.equal(fileContext.status?.label, "modified (unstaged)");
    assert.equal(context.statuses.get("tracked.ts")?.label, "modified (unstaged)");
    assert.equal(context.project.dirty, true);
  });
});

test("reports ignored files without marking an otherwise clean repository dirty", async () => {
  await withGitProject(async (root) => {
    await writeFile(join(root, ".gitignore"), "ignored.ts\n");
    await git(root, "add", ".gitignore");
    await git(root, "commit", "-m", "ignore generated file");
    await writeFile(join(root, "ignored.ts"), "generated\n");
    const context = await createGitContext(root);
    assert.ok(context);
    assert.equal(context.statuses.get("ignored.ts")?.label, "ignored");
    assert.equal(context.project.dirty, false);
  });
});

test("loads current-line blame and bounded file history without author email", async () => {
  await withGitProject(async (root) => {
    await writeFile(join(root, "tracked.ts"), "one\nupdated\nthree\n");
    await git(root, "add", "tracked.ts");
    await git(root, "commit", "-m", "update tracked line");

    const context = await createGitContext(root);
    assert.ok(context);
    const blame = await context.getBlame("tracked.ts", 2);
    assert.equal(blame?.author, "Test User");
    assert.equal(blame?.summary, "update tracked line");
    assert.equal(blame?.committed, true);
    assert.equal(JSON.stringify(blame).includes("test@example.com"), false);
    const history = await context.getHistory("tracked.ts");
    assert.deepEqual(
      history.map((entry) => entry.summary),
      ["update tracked line", "initial snapshot"],
    );
  });
});

test("resolves commit and branch revisions before loading bounded file content", async () => {
  await withGitProject(async (root) => {
    const context = await createGitContext(root);
    assert.ok(context);
    const revision = await context.loadRevision("tracked.ts", "main");
    assert.equal(revision.revision, "main");
    assert.match(revision.commit, /^[0-9a-f]{40}$/);
    assert.match(revision.blob ?? "", /^[0-9a-f]{40}$/);
    assert.deepEqual(revision.lines, ["one", "two", "three"]);
    await assert.rejects(context.loadRevision("tracked.ts", "--help"), /Unknown Git revision/);
    await assert.rejects(context.loadRevision("tracked.ts", "missing"), /Unknown Git revision/);
  });
});

test("keeps status, diff, and revision paths relative to a nested project root", async () => {
  await withGitProject(async (root) => {
    await mkdir(join(root, "packages", "demo"), { recursive: true });
    await writeFile(join(root, "packages", "demo", "nested.ts"), "before\n");
    await git(root, "add", "packages/demo/nested.ts");
    await git(root, "commit", "-m", "add nested project");
    await writeFile(join(root, "packages", "demo", "nested.ts"), "after\n");

    const context = await createGitContext(join(root, "packages", "demo"));
    assert.ok(context);
    assert.equal(context.project.projectPrefix, "packages/demo/");
    assert.deepEqual([...context.statuses.keys()], ["nested.ts"]);
    assert.equal(context.statuses.get("nested.ts")?.label, "modified (unstaged)");
    assert.deepEqual((await context.getFileContext("nested.ts")).hunks[0]?.changedLines, [1]);
    assert.deepEqual((await context.loadRevision("nested.ts", "HEAD")).lines, ["before"]);
  });
});

test("does not advance hunk lines for Git no-newline metadata", async () => {
  await withGitProject(async (root) => {
    await writeFile(join(root, "single.txt"), "old");
    await git(root, "add", "single.txt");
    await git(root, "commit", "-m", "add single line");
    await writeFile(join(root, "single.txt"), "new\n");
    const context = await createGitContext(root);
    assert.ok(context);
    const hunk = (await context.getFileContext("single.txt")).hunks[0];
    assert.ok(hunk?.lines.includes("\\ No newline at end of file"));
    assert.deepEqual(hunk?.changedLines, [1]);
  });
});

test("reports children of ignored directories with per-file status", async () => {
  await withGitProject(async (root) => {
    await writeFile(join(root, ".gitignore"), "generated/\n");
    await git(root, "add", ".gitignore");
    await git(root, "commit", "-m", "ignore generated directory");
    await mkdir(join(root, "generated"));
    await writeFile(join(root, "generated", "a.ts"), "generated\n");
    const context = await createGitContext(root);
    assert.ok(context);
    assert.equal(context.statuses.get("generated/a.ts")?.label, "ignored");
  });
});

test("retains followed historical paths when a file was renamed", async () => {
  await withGitProject(async (root) => {
    await writeFile(join(root, "old-name.ts"), "before rename\n");
    await git(root, "add", "old-name.ts");
    await git(root, "commit", "-m", "add old path");
    await git(root, "mv", "old-name.ts", "new-name.ts");
    await git(root, "commit", "-m", "rename path");
    const context = await createGitContext(root);
    assert.ok(context);
    const history = await context.getHistory("new-name.ts");
    const oldEntry = history.find((entry) => entry.summary === "add old path");
    assert.equal(oldEntry?.path, "old-name.ts");
    const revision = await context.loadRevision("new-name.ts", oldEntry?.commit ?? "", oldEntry?.path);
    assert.equal(revision.path, "old-name.ts");
    assert.deepEqual(revision.lines, ["before rename"]);
  });
});

test("returns undefined outside a Git repository", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-file-context-no-git-test-"));
  try {
    assert.equal(await createGitContext(root), undefined);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("drains cancelled Git processes before releasing the context", async () => {
  await withGitProject(async (root) => {
    const context = await createGitContext(root);
    assert.ok(context);
    const controller = new AbortController();
    const reading = context.getFileContext("tracked.ts", controller.signal);
    const rejected = assert.rejects(reading);
    controller.abort();
    await context.whenIdle();
    await rejected;
    await context.whenIdle();
    assert.equal((await context.getHistory("tracked.ts")).length, 1);
  });
});
