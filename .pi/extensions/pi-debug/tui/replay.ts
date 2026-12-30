import { type Static, Type } from "typebox";
import type { Command } from "./index.js";
import { launch } from "./sandbox.js";

export const dimensions = {
  cols: Type.Integer({ minimum: 1, maximum: 240 }),
  rows: Type.Integer({ minimum: 1, maximum: 100 }),
};
const sizeSchema = Type.Object(dimensions, { additionalProperties: false });
export const sizesSchema = Type.Array(sizeSchema, { minItems: 1, maxItems: 6, uniqueItems: true });

const runSchema = Type.Object({
  ...dimensions,
  status: Type.Union([Type.Literal("passed"), Type.Literal("ran"), Type.Literal("failed")]),
  checks: Type.Integer(),
  failedStep: Type.Optional(Type.Integer()),
  reason: Type.Optional(Type.String()),
});
export const replaySchema = Type.Object({
  kind: Type.Literal("replay"),
  steps: Type.Integer(),
  runs: Type.Array(runSchema),
});

type Run = Static<typeof runSchema>;

export function createTerminal(start: Command, onIdleExit: () => void) {
  let child: ReturnType<typeof launch> | undefined;
  const lifetime = new AbortController();
  const steps: Command[] = [];
  const originalSize = { cols: start.cols ?? 80, rows: start.rows ?? 24 };
  let recording = start.record === true;
  let bytes = 0;

  async function closeChild() {
    const current = child;
    child = undefined;
    await current?.close();
  }

  async function request(command: Command, signal: AbortSignal) {
    signal.throwIfAborted();
    if (command.action === "start") {
      const started = launch(command.extensions ?? []);
      child = started;
      void started.closed.then(() => {
        if (child === started) onIdleExit();
      });
    }
    if (!child) throw new Error("Use pi_debug start first.");
    const result = await child.request(command, signal);
    signal.throwIfAborted();
    return result;
  }

  async function replay(size: Static<typeof sizeSchema>, signal: AbortSignal): Promise<Run> {
    await closeChild();
    let checks = 0;
    for (const [index, step] of steps.entries()) {
      const failed = (reason: string): Run => ({ ...size, checks, status: "failed", failedStep: index + 1, reason });
      try {
        const result = await request(index === 0 ? { ...step, ...size } : step, signal);
        if (result.kind === "error")
          return failed(result.text.startsWith("Timed out") ? "wait timed out" : "action rejected");
        if (result.kind === "exited") {
          await closeChild();
          return failed("terminal exited");
        }
        if (step.waitFor) checks++;
      } catch {
        await closeChild();
        signal.throwIfAborted();
        return failed("terminal unavailable");
      }
    }
    return { ...size, status: checks ? "passed" : "ran", checks };
  }

  return {
    get running() {
      return child !== undefined;
    },
    async close() {
      lifetime.abort();
      steps.length = 0;
      await closeChild();
    },
    async execute(command: Command, cancel?: AbortSignal) {
      const signal = cancel ? AbortSignal.any([lifetime.signal, cancel]) : lifetime.signal;
      signal.throwIfAborted();
      if (command.action === "replay") {
        if (!steps.length) throw new Error("Use pi_debug start with record: true before replay.");
        if (command.sizes && steps.some((step) => step.action === "resize")) {
          throw new Error("Cannot vary sizes when the recording includes resize.");
        }
        recording = false;
        const runs: Run[] = [];
        for (const size of command.sizes ?? [originalSize]) {
          runs.push(await replay(size, signal));
          signal.throwIfAborted();
        }
        return { kind: "replay" as const, steps: steps.length, runs };
      }
      if (recording && command.action !== "log") {
        const length = Buffer.byteLength(JSON.stringify(command));
        if (steps.length >= 32 || bytes + length > 32 * 1024) {
          throw new Error("Recording limit reached (32 steps or 32 KiB). Replay or stop before continuing.");
        }
        bytes += length;
        steps.push(structuredClone(command));
      }
      try {
        const result = await request(command, signal);
        if (result.kind === "exited") await closeChild();
        return result;
      } catch (error) {
        await closeChild();
        throw error;
      }
    },
  };
}
