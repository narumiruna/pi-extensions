import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { type Static, Type } from "typebox";

const MAX_INPUT_BYTES = 64 * 1024;
const MAX_PRINT_BYTES = 8 * 1024;
const MAX_RESULT_BYTES = 16 * 1024;
const MAX_DEPTH = 64;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

const parameters = Type.Object(
  {
    code: Type.String({
      minLength: 1,
      maxLength: 20_000,
      description: "Raw Python source, without Markdown fences. The last expression is the result.",
    }),
    input: Type.Optional(
      Type.Record(Type.String(), Type.Unknown(), {
        description: "JSON object available in Python as the global variable data. Defaults to an empty dict.",
      }),
    ),
  },
  { additionalProperties: false },
);

const errorKind = Type.Enum(["syntax", "runtime", "limit", "output", "internal"]);
const streams = { stdout: Type.String(), stderr: Type.String() };
const objectOptions = { additionalProperties: false };
const json = Type.Unsafe<Json>({ $ref: "#/$defs/json" });
const outputSchema = Type.Union(
  [
    Type.Object({ ok: Type.Literal(true), result: json, ...streams }, objectOptions),
    Type.Object(
      {
        ok: Type.Literal(false),
        error: Type.Object({ kind: errorKind, message: Type.String() }, objectOptions),
        ...streams,
      },
      objectOptions,
    ),
  ],
  {
    $defs: {
      json: Type.Union([
        Type.Null(),
        Type.Boolean(),
        Type.Number(),
        Type.String(),
        Type.Array(json),
        Type.Object({}, { additionalProperties: json }),
      ]),
    },
  },
);

class ToolError extends Error {
  constructor(
    readonly kind: Static<typeof errorKind>,
    message: string,
  ) {
    super(message);
  }
}

function isJsonNumber(value: number): boolean {
  return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value));
}

function toMontyInput(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new ToolError("limit", "Input is nested too deeply.");
  if (typeof value === "number" && !isJsonNumber(value)) {
    throw new ToolError("runtime", "Input numbers must be finite and integers must be JavaScript safe integers.");
  }
  if (Array.isArray(value)) return value.map((item: unknown) => toMontyInput(item, depth + 1));
  // A Map preserves literal JSON keys instead of interpreting Monty's object type markers.
  if (value !== null && typeof value === "object") {
    return new Map(Object.entries(value).map(([key, item]) => [key, toMontyInput(item, depth + 1)]));
  }
  return value;
}

function toJsonResult(value: unknown): Json {
  let remaining = MAX_RESULT_BYTES;
  function charge(bytes: number) {
    remaining -= bytes;
    if (remaining < 0) throw new ToolError("limit", "Result exceeds 16 KiB of JSON.");
  }

  function visit(item: unknown, depth: number): Json {
    if (depth > MAX_DEPTH) throw new ToolError("limit", "Result is nested too deeply.");
    if (
      item === null ||
      typeof item === "boolean" ||
      typeof item === "string" ||
      (typeof item === "number" && isJsonNumber(item))
    ) {
      charge(Buffer.byteLength(JSON.stringify(item)));
      return item;
    }
    if (Array.isArray(item) && !Object.hasOwn(item, "__tuple__")) {
      charge(2 + Math.max(0, item.length - 1));
      return item.map((child: unknown) => visit(child, depth + 1));
    }
    if (item instanceof Map) {
      charge(2 + Math.max(0, item.size - 1));
      const entries: [string, Json][] = [];
      for (const [key, child] of item) {
        if (typeof key !== "string") throw new ToolError("output", "Result dict keys must be strings.");
        charge(1 + Buffer.byteLength(JSON.stringify(key)));
        entries.push([key, visit(child, depth + 1)]);
      }
      return Object.fromEntries(entries);
    }
    throw new ToolError("output", "Final expression is not JSON-compatible. Convert it explicitly.");
  }

  return visit(value, 0);
}

type Result = Static<typeof outputSchema>;
type MontyModule = typeof import("@pydantic/monty");

async function run({ code, input = {} }: Static<typeof parameters>, signal?: AbortSignal): Promise<Result> {
  signal?.throwIfAborted();
  let stdout = "";
  let stderr = "";
  let monty: MontyModule | undefined;
  try {
    const data = toMontyInput(input);
    if (Buffer.byteLength(JSON.stringify(input)) > MAX_INPUT_BYTES) {
      throw new ToolError("limit", "Input exceeds 64 KiB of JSON.");
    }
    try {
      monty = await import("@pydantic/monty");
    } catch {
      throw new ToolError(
        "internal",
        "Monty could not load. Run npm ci --ignore-scripts in .pi/extensions/monty-codemode.",
      );
    }

    const prints = new monty.CollectStreams(MAX_PRINT_BYTES);
    let value: unknown;
    try {
      await using pool = await monty.Monty.create({ minProcesses: 0, maxProcesses: 1, requestTimeout: 2 });
      await using session = await pool.checkout({
        scriptName: "monty-codemode.py",
        limits: { maxFeedDurationSecs: 1, maxMemory: 16 * 1024 * 1024, maxTotalSleepSecs: 0 },
      });
      signal?.throwIfAborted();
      value = await session.feedRun(code, { inputs: { data }, printCallback: prints });
    } finally {
      for (const { stream, text } of prints.output) {
        if (stream === "stdout") stdout += text;
        else stderr += text;
      }
    }

    signal?.throwIfAborted();
    return { ok: true, result: toJsonResult(value), stdout, stderr };
  } catch (error) {
    signal?.throwIfAborted();
    const failure = describeError(error, monty);
    return { ok: false, error: { ...failure, message: failure.message.slice(0, 2_000) }, stdout, stderr };
  }
}

function describeError(
  error: unknown,
  monty: MontyModule | undefined,
): { kind: Static<typeof errorKind>; message: string } {
  if (error instanceof ToolError) return { kind: error.kind, message: error.message };
  if (monty && error instanceof monty.MontySyntaxError) {
    return { kind: "syntax", message: error.display("traceback") };
  }
  if (monty && error instanceof monty.MontyRuntimeError) {
    const limited = ["TimeoutError", "MemoryError", "RecursionError"].includes(error.exception.typeName);
    return { kind: limited ? "limit" : "runtime", message: error.display("traceback") };
  }
  if (monty && error instanceof monty.MontyCrashedError && error.timedOut) {
    return { kind: "limit", message: error.message };
  }
  return { kind: "internal", message: error instanceof Error ? error.message : "Monty execution failed." };
}

export default function (pi: ExtensionAPI) {
  pi.registerTool({
    name: "monty-codemode",
    label: "Monty Codemode",
    description:
      "Run a short Python snippet in a fresh Monty sandbox. Pass JSON as input and read it from data. No filesystem, network, shell, or other Pi tools.",
    promptSnippet: "Run Python in a Monty sandbox",
    exposure: "model-only",
    executionMode: "sequential",
    parameters,
    outputSchema,
    async execute(_toolCallId, params, signal) {
      const result = await run(params, signal);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: result,
        details: undefined,
        isError: !result.ok,
      };
    },
  });
}
