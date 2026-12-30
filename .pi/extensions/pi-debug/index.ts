import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { Check } from "typebox/value";
import { installRuntime, runtimeOutputSchema, runtimeParameters } from "./runtime/index.js";
import { DIAGNOSTIC_ACTIONS } from "./runtime/report.js";
import { installTui, TUI_ACTIONS, tuiParameters } from "./tui/index.js";
import { outputSchema as tuiOutputSchema } from "./tui/output.js";

const actions = [...TUI_ACTIONS, ...DIAGNOSTIC_ACTIONS] as const;
const parameters = Type.Object(
  {
    ...tuiParameters.properties,
    ...runtimeParameters.properties,
    action: Type.Optional(
      Type.Unsafe<(typeof actions)[number]>(
        StringEnum(actions, {
          description: "Defaults to status for the current session. TUI actions require an explicit action.",
        }),
      ),
    ),
  },
  { additionalProperties: false },
);

export default function piDebug(pi: ExtensionAPI, now = Date.now) {
  const tui = installTui(pi);
  const runtime = installRuntime(pi, now);

  pi.registerTool({
    name: "pi_debug",
    label: "Debug Pi",
    promptSnippet: "Inspect current runtime diagnostics or drive an isolated offline Pi TUI",
    description:
      "Inspect the current Pi session (model, cache, tools, extensions, provider requests, context and timing) or control a separate offline TUI. " +
      `Runtime actions work without start. TUI actions: ${TUI_ACTIONS.join(", ")}. Use inspect for child diagnostics. ` +
      "Await each action in order. Results capped at 50 KiB or 2,000 lines. Never enter secrets.",
    promptGuidelines: [
      "Use pi_debug status first for model routing, prompt caching, tool availability, extension registration or provider exposure. Request sections for more detail.",
      "Use pi_debug start to test workspace extensions in an isolated TUI. Stop it in finally.",
    ],
    exposure: "codemode",
    executionMode: "sequential",
    parameters,
    outputSchema: Type.Union([tuiOutputSchema, runtimeOutputSchema]),
    async execute(_id, args, signal, _onUpdate, ctx) {
      if (Check(tuiParameters, args)) return tui(args, signal);
      if (Check(runtimeParameters, args)) {
        signal?.throwIfAborted();
        return runtime(args, ctx);
      }
      throw new Error(
        "Invalid pi_debug arguments. Specify an action for TUI controls and do not mix TUI and runtime options.",
      );
    },
  });
}
