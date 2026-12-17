import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { createMockContext, createMockPi } from "../../../test/support.js";
import { projectLinkPath, registerViewerOffers } from "../src/file-links.js";

const cwd = resolve("workspace");

it("resolves Markdown destinations once, including Pi Inline's local file URLs", () => {
  const local = join("docs", "筆記 #1.md");
  const fileUrl = pathToFileURL(join(cwd, local)).href;
  expect(projectLinkPath(cwd, "./docs/%E7%AD%86%E8%A8%98%20%231.md#L3")).toBe(local);
  expect(projectLinkPath(cwd, fileUrl)).toBe(local);
  expect(projectLinkPath(cwd, `${fileUrl}#section`)).toBe(local);
  expect(projectLinkPath(cwd, "README.md#heading")).toBe("README.md");
  expect(projectLinkPath(cwd, "./a%2520b.txt")).toBe("a%20b.txt");
});

it("excludes unrelated, ambiguous and non-project links from viewer offers", () => {
  for (const href of [
    "https://example.test/file",
    "mailto:foo@example.test",
    "custom:note",
    "//host/path",
    "file://host/path",
    "#heading",
    "./readme?view=plain",
    "../outside",
    "%2E%2E/outside",
    pathToFileURL(resolve(cwd, "../outside")).href,
    "./%00",
    "./%1B[2J",
    "./%ZZ",
  ])
    expect(projectLinkPath(cwd, href), href).toBeUndefined();
});

function fixture() {
  const { pi, events, eventBus } = createMockPi();
  const ctx = createMockContext({ mode: "tui", cwd }).ctx as ExtensionContext;
  const session = ctx.sessionManager;
  const openFile = vi.fn(async (_ctx: ExtensionContext, _path: string) => {});
  const busy = vi.fn(() => false);
  registerViewerOffers(pi, busy, openFile);
  const emit = (type: string, context = ctx) => {
    for (const hook of events.get(type) ?? []) hook({ type }, context);
  };
  const request = (data: unknown) => eventBus.emit("files:viewer-offer:v1", data);
  const offers = (href = "./guide.md") => {
    const callbacks: Array<() => void> = [];
    request({ session, href, offer: (open: () => void) => callbacks.push(open) });
    return callbacks;
  };
  return { ctx, session, openFile, busy, emit, request, offers };
}

it("offers synchronously for the matching TUI session and binds the original target once", () => {
  const f = fixture();
  expect(f.offers()).toEqual([]);
  f.emit("session_start");
  const offer = vi.fn<(_open: () => void) => void>();
  const data = { session: f.session, href: "./Release%20Notes.md#L2", offer };
  f.request(data);
  expect(offer).toHaveBeenCalledOnce();
  expect(f.openFile).not.toHaveBeenCalled();
  data.href = "other.md";
  const [open] = offer.mock.calls[0];
  open();
  open();
  expect(f.openFile).toHaveBeenCalledExactlyOnceWith(f.ctx, "Release Notes.md");
});

it("ignores malformed requests, foreign managers, inactive UIs, and ineligible links", () => {
  const f = fixture();
  f.emit("session_start");
  const offer = vi.fn();
  const valid = { session: f.session, href: "readme.md", offer };
  const other = createMockContext().ctx as ExtensionContext;
  for (const data of [
    undefined,
    null,
    {},
    Object.assign([], valid),
    { ...valid, session: other.sessionManager },
    { ...valid, session: undefined },
    { ...valid, href: 1 },
    { ...valid, offer: "open" },
    {
      ...valid,
      get href() {
        throw new Error("malformed");
      },
    },
  ])
    f.request(data);
  expect(offer).not.toHaveBeenCalled();
  for (const href of ["", "#heading", "./a?x", "https://example.test", "../readme", "./%ZZ"]) {
    expect(f.offers(href), href).toEqual([]);
  }
  for (const mode of ["rpc", "json", "print", "tui"]) {
    f.emit("session_start", createMockContext({ mode, hasUI: mode === "rpc", cwd, sessionManager: f.session }).ctx);
    expect(f.offers()).toEqual([]);
  }
  expect(f.openFile).not.toHaveBeenCalled();
});

it.each(["session_tree", "session_start", "session_shutdown"])("invalidates a pending offer on %s", (type) => {
  const f = fixture();
  f.emit("session_start");
  const [stale] = f.offers();
  f.emit(type);
  if (type === "session_shutdown") {
    f.emit("session_tree");
    expect(f.offers()).toEqual([]);
    f.emit("session_start");
  }
  stale();
  expect(f.openFile).not.toHaveBeenCalled();
  const fresh = f.offers();
  expect(fresh).toHaveLength(1);
  fresh[0]();
  expect(f.openFile).toHaveBeenCalledExactlyOnceWith(f.ctx, "guide.md");
});

it("retires the previous TUI manager and ignores its late events", () => {
  const f = fixture();
  f.emit("session_start");
  const [stale] = f.offers();
  const next = createMockContext({ mode: "tui", cwd }).ctx as ExtensionContext;
  f.emit("session_start", next);
  f.emit("session_tree");
  expect(f.offers()).toEqual([]);
  stale();
  expect(f.openFile).not.toHaveBeenCalled();
  f.emit("session_shutdown");
  f.request({ session: next.sessionManager, href: "next.txt", offer: (open: () => void) => open() });
  expect(f.openFile).toHaveBeenCalledExactlyOnceWith(next, "next.txt");
});

it("rechecks Files ownership before activation and consumes even a rejected callback", () => {
  const f = fixture();
  f.emit("session_start");
  const [open] = f.offers();
  f.busy.mockReturnValue(true);
  expect(f.offers()).toEqual([]);
  open();
  f.busy.mockReturnValue(false);
  open();
  expect(f.openFile).not.toHaveBeenCalled();
});

it("honors the original and current signals, including a cancelled turn that has since ended", () => {
  const f = fixture();
  const controller = new AbortController();
  Object.assign(f.ctx, { signal: controller.signal, isIdle: () => false });
  f.emit("session_start");
  const [pending] = f.offers();
  controller.abort();
  expect(f.offers()).toEqual([]);
  Object.assign(f.ctx, { signal: undefined });
  pending();
  const [fresh] = f.offers();
  Object.assign(f.ctx, { signal: AbortSignal.abort() });
  fresh();
  expect(f.openFile).not.toHaveBeenCalled();
});

it("ignores retained callbacks if Pi invalidates the context without a shutdown hook", () => {
  const f = fixture();
  f.emit("session_start");
  const [open] = f.offers();
  Object.defineProperty(f.ctx, "sessionManager", {
    get() {
      throw new Error("Extension runtime is no longer active");
    },
  });
  open();
  expect(f.offers()).toEqual([]);
  expect(f.openFile).not.toHaveBeenCalled();
});
