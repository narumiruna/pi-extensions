import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { beforeAll, describe, test, vi } from "vitest";
import type { FileQuoteExplorer } from "../src/file-context-explorer.js";

const files = Array.from({ length: 14 }, (_, i) => `file-${i + 10}.txt`);
const lines = files.map((file) => `match ${file}`);

describe.for(["native", "legacy"])("Pi TUI paging: %s", (host) => {
  let Explorer: typeof FileQuoteExplorer;

  beforeAll(async () => {
    vi.resetModules();
    if (host === "legacy") {
      vi.doMock("@earendil-works/pi-tui", async (importOriginal) => {
        const { getSelectPageIndex: _, ...legacy } = await importOriginal<typeof import("@earendil-works/pi-tui")>();
        return legacy;
      });
    }
    Explorer = (await import("../src/file-context-explorer.js")).FileQuoteExplorer;
    return () => {
      vi.doUnmock("@earendil-works/pi-tui");
      vi.resetModules();
    };
  });

  function createExplorer(paths = files, content = lines) {
    const bindings = new Map([
      ["prev", "tui.select.pageUp"],
      ["next", "tui.select.pageDown"],
      ["open", "tui.select.confirm"],
      ["down", "tui.select.down"],
    ]);
    return new Explorer({
      tui: { terminal: { rows: 12 }, requestRender() {} } as never,
      theme: {
        fg: (_color: string, text: string) => text,
        bg: (_color: string, text: string) => text,
        bold: (text: string) => text,
      } as never,
      keybindings: { matches: (data: string, key: string) => bindings.get(data) === key } as never,
      files: paths,
      loadFile: async (path) => ({ path, lines: content }),
      gitContext: {
        statuses: new Map(),
        getFileContext: async () => ({ hunks: [{ lines: content, changedLines: [] }] }),
      } as never,
      done: () => assert.fail("paging must not close the explorer"),
    });
  }

  for (const mode of ["files", "preview", "contents"] as const) {
    test(`${mode} uses remapped page keys, clamps at both ends and keeps the selection visible`, async () => {
      const explorer = createExplorer(mode === "files" ? files : ["example.txt"]);
      if (mode === "preview") explorer.handleInput("open");
      if (mode === "contents") {
        explorer.handleInput("\u0006");
        explorer.handleInput("match");
      }
      await setImmediate();
      for (const [key, index] of [
        ["prev", 0],
        ["next", 10],
        ["next", 13],
        ["prev", 3],
        ["prev", 0],
        ["down", 1],
      ] as const) {
        explorer.handleInput(key);
        const selected = explorer.render(100).find((row) => row.startsWith(">"));
        const expected = mode === "contents" ? `L${index + 1} ` : files[index];
        assert.ok(selected?.includes(expected), `${key}: expected ${expected}, got ${selected}`);
      }
    });
  }

  test("diff paging clamps to the last visible rows and returns to the first row", async () => {
    const explorer = createExplorer(files, [...lines, ...lines]);
    explorer.handleInput("open");
    await setImmediate();
    explorer.handleInput("d");
    for (const [key, range] of [
      ["next", "11-16"],
      ["next", "21-26"],
      ["next", "23-28"],
      ["prev", "13-18"],
      ["prev", "3-8"],
      ["prev", "1-6"],
      ["down", "2-7"],
    ] as const) {
      explorer.handleInput(key);
      assert.ok(explorer.render(120).at(-1)?.includes(`rows ${range}/28`));
    }
  });

  test("page keys leave empty files, search results, previews and diffs unchanged", async () => {
    function checkEmpty(explorer: FileQuoteExplorer) {
      const before = explorer.render(100);
      for (const key of ["next", "prev"]) {
        explorer.handleInput(key);
        assert.deepEqual(explorer.render(100), before);
      }
    }
    const empty = createExplorer([]);
    checkEmpty(empty);
    empty.handleInput("\u0006");
    checkEmpty(empty);
    const file = createExplorer(files, []);
    file.handleInput("open");
    await setImmediate();
    checkEmpty(file);
    file.handleInput("d");
    checkEmpty(file);
  });
});
