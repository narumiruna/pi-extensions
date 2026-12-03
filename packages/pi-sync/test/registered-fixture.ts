import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { createMockPi as baseMockPi } from "../../../test/support.js";
import { registerFixtureCleanup } from "./helpers.js";

async function start(mock: ReturnType<typeof baseMockPi>, ctx: ExtensionContext) {
  for (const handler of mock.events.get("session_start") ?? [])
    await handler({ type: "session_start", reason: "startup" }, ctx);
}

async function shutdown(mock: ReturnType<typeof baseMockPi>, ctx: ExtensionContext) {
  for (const handler of mock.events.get("session_shutdown") ?? [])
    await handler({ type: "session_shutdown", reason: "reload" }, ctx);
}

export async function runRegisteredCommand(
  mock: ReturnType<typeof baseMockPi>,
  ctx: ExtensionCommandContext,
  args: string,
) {
  try {
    await start(mock, ctx);
    await mock.commands.get("sync")?.handler(args, ctx);
  } finally {
    await shutdown(mock, ctx);
  }
}

/** Start the real registered lifecycle before the first command in each legacy command fixture. */
export function createRegisteredMockPi(options: Parameters<typeof baseMockPi>[0] = {}) {
  const mock = baseMockPi(options);
  const started = new WeakMap<object, Promise<unknown>>();
  const tracked = new WeakSet<object>();
  const pi = new Proxy<ExtensionAPI>(mock.pi, {
    get(target, key) {
      if (key === "on") {
        const on = target.on as (event: string, handler: (data: unknown, ctx: ExtensionContext) => unknown) => void;
        return ((event: string, handler: (data: unknown, ctx: ExtensionContext) => unknown) => {
          if (event === "session_start")
            return on(event, (data, ctx) => {
              const manager = ctx.sessionManager;
              if (!tracked.has(manager)) {
                registerFixtureCleanup(() => shutdown(mock, ctx));
                tracked.add(manager);
              }
              const ready = Promise.resolve(handler(data, ctx));
              started.set(manager, ready);
              return ready;
            });
          if (event === "session_shutdown")
            return on(event, async (data, ctx) => {
              await handler(data, ctx);
              started.delete(ctx.sessionManager);
            });
          return on(event, handler);
        }) as typeof target.on;
      }
      if (key === "registerCommand")
        return ((name, definition) =>
          target.registerCommand(name, {
            ...definition,
            handler: async (args, ctx) => {
              if (!ctx.hasUI) return definition.handler(args, ctx);
              await (started.get(ctx.sessionManager) ?? start(mock, ctx));
              return definition.handler(args, ctx);
            },
          })) as typeof target.registerCommand;
      return Reflect.get(target, key, target);
    },
  });
  return { ...mock, pi };
}
