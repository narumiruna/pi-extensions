import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionHandler,
  ExtensionUIContext,
  SessionShutdownEvent,
  SessionStartEvent,
} from "@earendil-works/pi-coding-agent";
import { ProcessTerminal, TuiMainScreen } from "@earendil-works/pi-tui";
import { afterEach, expect, test, vi } from "vitest";
import { saveCodeBlockCopyMode } from "../src/settings.js";
import { showInlineSettings } from "../src/settings-menu.js";

vi.mock("../src/settings-menu.js", () => ({ showInlineSettings: vi.fn() }));
vi.mock("../src/settings.js", { spy: true });

afterEach(() => vi.unstubAllEnvs());

type Menu = Parameters<typeof showInlineSettings>[1];
type LoadMenu = NonNullable<Parameters<typeof import("../src/index.js").default>[1]>;

async function fixture(onTestFinished: (cleanup: () => void | Promise<void>) => void, loadMenu?: LoadMenu) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-inline-command-"));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  vi.stubEnv("PI_CODING_AGENT_DIR", cwd);
  const { default: extension } = await import("../src/index.js");
  const handlers = new Map<string, unknown>();
  const register = vi.fn<ExtensionAPI["registerCommand"]>();
  extension(
    {
      on: (event: string, handler: unknown) => handlers.set(event, handler),
      registerCommand: register,
      registerMarkdownTransformer: vi.fn(),
    } as unknown as ExtensionAPI,
    loadMenu,
  );
  const start = handlers.get("session_start") as ExtensionHandler<SessionStartEvent>;
  const shutdown = handlers.get("session_shutdown") as ExtensionHandler<SessionShutdownEvent>;
  const commands = new Map(register.mock.calls);
  const tui = new TuiMainScreen(new ProcessTerminal());
  vi.spyOn(tui, "requestRender").mockImplementation(() => {});
  let widget: { dispose?(): void } | undefined;
  const notify = vi.fn<ExtensionUIContext["notify"]>();
  const setWidget = vi.fn<ExtensionUIContext["setWidget"]>((_key, content) => {
    widget?.dispose?.();
    widget = typeof content === "function" ? content(tui, {} as ExtensionUIContext["theme"]) : undefined;
  });
  const ctx = {
    cwd,
    mode: "tui",
    hasUI: true,
    sessionManager: {},
    ui: { notify, setWidget },
  } as unknown as ExtensionCommandContext;
  const restart = () => start({ type: "session_start", reason: "startup" }, ctx);
  const stop = async () => {
    await shutdown({ type: "session_shutdown", reason: "quit" }, ctx);
  };
  const menu = vi.mocked(showInlineSettings).mockReset().mockResolvedValue(undefined);
  await restart();
  onTestFinished(stop);
  return {
    menu,
    notify,
    restart,
    stop,
    dispose: () => widget?.dispose?.(),
    async run(args = "", overrides?: Partial<ExtensionCommandContext>) {
      const command = commands.get("inline");
      if (!command) throw new Error("Unregistered command: inline");
      await command.handler(args, { ...ctx, ...overrides });
    },
  };
}

test("only an eligible owned command loads the menu and concurrent opens share that owner slot", async ({
  onTestFinished,
}) => {
  const pending = Promise.withResolvers<{ showInlineSettings: typeof showInlineSettings }>();
  const loadMenu = vi.fn<LoadMenu>().mockReturnValue(pending.promise);
  const host = await fixture(onTestFinished, loadMenu);
  expect(loadMenu).not.toHaveBeenCalled();
  await expect(host.run("on")).rejects.toThrow("no arguments");
  for (const mode of ["rpc", "print", "json"] as const) {
    await expect(host.run("", { mode })).rejects.toThrow("terminal UI");
  }
  await expect(host.run("", { hasUI: false })).rejects.toThrow("terminal UI");
  await host.run("", { sessionManager: {} as ExtensionCommandContext["sessionManager"] });
  expect(loadMenu).not.toHaveBeenCalled();

  const opened = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  host.menu.mockImplementationOnce(() => {
    opened.resolve();
    return closed.promise;
  });
  const running = host.run();
  await host.run();
  expect(loadMenu).toHaveBeenCalledOnce();
  expect(host.menu).not.toHaveBeenCalled();
  pending.resolve({ showInlineSettings });
  await opened.promise;
  await host.run();
  expect(loadMenu).toHaveBeenCalledOnce();
  expect(host.menu).toHaveBeenCalledOnce();
  closed.resolve();
  await running;
  await host.run();
  expect(loadMenu).toHaveBeenCalledTimes(2);
  expect(host.menu).toHaveBeenCalledTimes(2);
});

test("reports a current import failure and releases the menu slot for another attempt", async ({ onTestFinished }) => {
  const loadMenu = vi.fn<LoadMenu>().mockRejectedValueOnce(new Error("missing chunk"));
  loadMenu.mockResolvedValue({ showInlineSettings });
  const host = await fixture(onTestFinished, loadMenu);
  await expect(host.run()).rejects.toThrow("Could not load Inline settings");
  expect(host.menu).not.toHaveBeenCalled();
  await host.run();
  expect(host.menu).toHaveBeenCalledOnce();
});

test.for(["dispose", "stop", "restart"] as const)(
  "releases a waiting command on %s without opening or reporting a late import",
  async (action, { onTestFinished }) => {
    const pending = Promise.withResolvers<{ showInlineSettings: typeof showInlineSettings }>();
    const loadMenu = vi.fn<LoadMenu>().mockReturnValueOnce(pending.promise).mockResolvedValue({ showInlineSettings });
    const host = await fixture(onTestFinished, loadMenu);
    const command = host.run();
    expect(loadMenu).toHaveBeenCalledOnce();
    await host[action]();
    await command;
    if (action === "stop") pending.reject(new Error("late failure"));
    else pending.resolve({ showInlineSettings });
    await Promise.resolve();
    expect(host.menu).not.toHaveBeenCalled();
    expect(host.notify).not.toHaveBeenCalled();
    if (action !== "restart") await host.restart();
    await host.run();
    expect(host.menu).toHaveBeenCalledOnce();
  },
);

test("shutdown waits for a publishing copy settings write", async ({ onTestFinished }) => {
  const host = await fixture(onTestFinished);
  const publication = Promise.withResolvers<boolean>();
  const writing = Promise.withResolvers<Menu>();
  vi.mocked(saveCodeBlockCopyMode).mockReturnValueOnce(publication.promise);
  host.menu.mockImplementationOnce(async (_, options) => {
    const result = options.saveCodeBlockCopyMode("off", options.signal);
    writing.resolve(options);
    await result;
  });
  const command = host.run();
  const activeMenu = await writing.promise;
  const stopped = vi.fn();
  const shutdown = host.stop().then(stopped);
  expect(activeMenu.signal.aborted).toBe(true);
  await Promise.resolve();
  expect(stopped).not.toHaveBeenCalled();
  publication.resolve(true);
  await Promise.all([command, shutdown]);
  expect(stopped).toHaveBeenCalledOnce();
});
