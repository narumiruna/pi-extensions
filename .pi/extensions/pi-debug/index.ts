import { StringEnum } from "@earendil-works/pi-ai";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, type ExtensionAPI, truncateHead } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";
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

function choice<const T extends string>(values: T[], description?: string) {
  return Type.Unsafe<T>(StringEnum(values, { description }));
}

const parameters = Type.Object({
  action: choice(["start", "screen", "send", "resize", "reply", "log", "stop"]),
  extensions: Type.Optional(
    Type.Array(Type.String({ pattern: "^pi-[a-z0-9-]+$" }), {
      description: "Start only: workspace names from package.json, e.g. ['pi-notes']. Defaults to no extensions.",
      uniqueItems: true,
    }),
  ),
  tuiMode: Type.Optional(choice(["fullscreen", "regular"], "Start only. Default: fullscreen.")),
  text: Type.Optional(
    Type.String({ maxLength: 8192, description: "Send: type before keys, without Enter. Reply: mock assistant text." }),
  ),
  keys: Type.Optional(Type.Array(choice(Object.keys(keys) as (keyof typeof keys)[]), { maxItems: 64 })),
  cols: Type.Optional(Type.Integer({ minimum: 1, maximum: 240 })),
  rows: Type.Optional(Type.Integer({ minimum: 1, maximum: 100 })),
  waitFor: Type.Optional(
    Type.String({ maxLength: 256, description: "Wait up to 3 seconds for this substring in the screen snapshot." }),
  ),
});

export type Command = Omit<Static<typeof parameters>, "keys"> & { keys?: string[] };

export default function piDebug(pi: ExtensionAPI) {
  let session: ReturnType<typeof launch> | undefined;
  let busy = false;

  async function stop() {
    const current = session;
    session = undefined;
    await current?.close();
  }
  pi.on("session_shutdown", stop);
  pi.on("session_tree", stop);

  pi.registerTool({
    name: "pi_debug",
    label: "Debug Pi",
    promptSnippet: "Drive an isolated offline Pi TUI with selected local workspace extensions",
    description:
      "Start Pi in an empty project, inspect the screen, send text and keys, resize, reply to a pending mock request, " +
      "read the last 20 lifecycle events or stop. One terminal per session. Screens include columns x rows, status, " +
      "1-based cursor column,row and pending replies. Results capped at 50 KiB or 2,000 lines. Never enter secrets.",
    executionMode: "sequential",
    parameters,
    async execute(_id, args, signal) {
      if (busy) throw new Error("Wait for the previous pi_debug action to finish.");
      const { action, cols, rows } = args;
      if (action === "stop") {
        await stop();
        return { content: [{ type: "text", text: "Pi stopped." }], details: undefined };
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
        if (result.exited) await stop();
        const notice = "\n[Truncated. Resize to a smaller screen.]";
        const output = truncateHead(result.text, {
          maxBytes: DEFAULT_MAX_BYTES - notice.length,
          maxLines: DEFAULT_MAX_LINES - 1,
        });
        const text = output.content + (output.truncated ? notice : "");
        return { content: [{ type: "text", text }], details: undefined, isError: result.error };
      } catch (error) {
        await stop();
        throw error;
      } finally {
        busy = false;
      }
    },
  });
}
