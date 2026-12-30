import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
import { toolResult } from "./output.js";
import { launch } from "./sandbox.js";

const keys = {
  Enter: "\r",
  Esc: "\x1b",
  Tab: "\t",
  Backspace: "\x7f",
  Delete: "\x1b[3~",
  Up: "\x1b[A",
  Down: "\x1b[B",
  Right: "\x1b[C",
  Left: "\x1b[D",
  Home: "\x1b[H",
  End: "\x1b[F",
  PgUp: "\x1b[5~",
  PgDn: "\x1b[6~",
  "Ctrl+C": "\x03",
  "Ctrl+D": "\x04",
  "Ctrl+L": "\x0c",
  "Ctrl+O": "\x0f",
  "Ctrl+P": "\x10",
  "Ctrl+R": "\x12",
  "Ctrl+T": "\x14",
  "Ctrl+U": "\x15",
  "Alt+Enter": "\x1b\r",
  "Alt+Up": "\x1b[1;3A",
  "Shift+Enter": "\x1b[13;2u",
  "Shift+Tab": "\x1b[Z",
  F6: "\x1b[17~",
  F9: "\x1b[20~",
};

function choice<const T extends string>(values: readonly T[], description?: string) {
  return Type.Unsafe<T>(StringEnum(values, { description }));
}

export const TUI_ACTIONS = ["start", "screen", "send", "resize", "reply", "log", "stop"] as const;

export const tuiParameters = Type.Object(
  {
    action: choice(TUI_ACTIONS),
    extensions: Type.Optional(
      Type.Array(Type.String({ pattern: "^pi-[a-z0-9-]+$" }), {
        description: "Start only: workspace names from package.json, e.g. ['pi-notes']. Defaults to no extensions.",
        uniqueItems: true,
      }),
    ),
    tuiMode: Type.Optional(choice(["fullscreen", "regular"], "Start only. Default: fullscreen.")),
    text: Type.Optional(
      Type.String({
        maxLength: 8192,
        description: "Send: type before keys, without Enter. Reply: mock assistant text.",
      }),
    ),
    keys: Type.Optional(Type.Array(choice(Object.keys(keys) as (keyof typeof keys)[]), { maxItems: 64 })),
    cols: Type.Optional(Type.Integer({ minimum: 1, maximum: 240 })),
    rows: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
    waitFor: Type.Optional(
      Type.String({ maxLength: 256, description: "Wait up to 3 seconds for this substring in the screen snapshot." }),
    ),
  },
  { additionalProperties: false },
);

type TuiInput = Static<typeof tuiParameters>;
export type Command = Omit<TuiInput, "keys"> & { keys?: string[] };

export function installTui(pi: ExtensionAPI) {
  let session: ReturnType<typeof launch> | undefined;
  let busy = false;

  async function stop() {
    const current = session;
    session = undefined;
    await current?.close();
  }
  pi.on("session_shutdown", stop);
  pi.on("session_tree", stop);

  return async function executeTui(args: TuiInput, signal?: AbortSignal) {
    if (busy) throw new Error("Wait for the previous pi_debug action to finish.");
    const { action, cols, rows } = args;
    if (action === "stop") {
      await stop();
      return toolResult({ kind: "stopped" });
    }
    if (action === "start") {
      if (session) throw new Error("Pi already started. Use screen or stop first.");
      signal?.throwIfAborted();
      session = launch(args.extensions ?? []);
    }
    const current = session;
    if (!current) throw new Error("Use pi_debug start first.");
    if (action === "resize" && (!cols || !rows)) throw new Error("resize requires cols and rows.");
    if (action === "send" && !args.text && !args.keys?.length) throw new Error("send requires text or keys.");
    if (action === "reply" && !args.text) throw new Error("reply requires text.");

    busy = true;
    try {
      const result = await current.request({ ...args, keys: args.keys?.map((key) => keys[key]) }, signal);
      if (session !== current) throw new Error("Pi debug session closed.");
      if (result.kind === "exited") await stop();
      return toolResult(result);
    } catch (error) {
      await stop();
      throw error;
    } finally {
      busy = false;
    }
  };
}
