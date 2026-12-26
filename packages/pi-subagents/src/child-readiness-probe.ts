import * as fs from "node:fs";
import type { ExtensionFactory } from "@earendil-works/pi-coding-agent";
import { requestAccount } from "./account-request.js";
import { toolSourceId } from "./attachment-utils.js";
import { type ChildSelection, MAX_READINESS_FRAME_BYTES, takeCapturedReadiness } from "./broker-credentials.js";
import { type ChildReadinessFrame, isChildModelPair } from "./child-readiness.js";

export interface ChildReadinessState {
  refresh?: (signal: AbortSignal) => Promise<boolean>;
  fd: number;
  expectedTools: string[];
  selection: ChildSelection;
}

const captured = takeCapturedReadiness();

const childReadinessProbe: ExtensionFactory = captured
  ? async (pi) => {
      let getMcpError: (() => string | undefined) | undefined;
      if (captured.mcp) {
        try {
          const { installChildMcp } = await import("./child-mcp.js");
          getMcpError = installChildMcp(pi, captured.mcp);
        } catch {
          getMcpError = () => "Subagent could not load Pi's MCP support.";
        }
      }
      createChildReadinessProbe(captured, writeReadinessFrame, closeDescriptor, getMcpError)(pi);
    }
  : () => undefined;

export default childReadinessProbe;

class ReadinessError extends Error {}

export function createChildReadinessProbe(
  readiness: ChildReadinessState,
  writeFrame: (fd: number, frame: string) => void = writeReadinessFrame,
  close: (fd: number) => void = closeDescriptor,
  getMcpError?: () => string | undefined,
): ExtensionFactory {
  return (pi) => {
    let settled = false;
    let started = false;
    let controller: AbortController | undefined;
    let deadline: NodeJS.Timeout | undefined;
    const publish = (value: ChildReadinessFrame) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      controller?.abort();
      let frame = `${JSON.stringify(value)}\n`;
      if (Buffer.byteLength(frame, "utf8") > MAX_READINESS_FRAME_BYTES) {
        frame = `${JSON.stringify({ ok: false, error: "Subagent readiness frame exceeded its size limit." })}\n`;
      }
      try {
        writeFrame(readiness.fd, frame);
      } finally {
        close(readiness.fd);
      }
    };
    const toolState = () => {
      const active = pi.getActiveTools();
      const missing = readiness.expectedTools.filter((tool) => !active.includes(tool));
      if (missing.length > 0) {
        throw new ReadinessError(`Unavailable subagent tools: ${missing.join(", ").slice(0, 512)}.`);
      }
      const all = new Map(pi.getAllTools().map((tool) => [tool.name, tool.sourceInfo.path]));
      const sources = readiness.expectedTools.map((tool) => {
        const source = all.get(tool);
        if (!source) throw new ReadinessError("Subagent child tool provenance is unavailable.");
        return toolSourceId(source);
      });
      return { active, sources };
    };

    pi.on("resources_discover", async (_event, ctx) => {
      if (settled || started) return;
      started = true;
      controller = new AbortController();
      const signal = ctx.signal ? AbortSignal.any([controller.signal, ctx.signal]) : controller.signal;
      deadline = setTimeout(() => publish({ ok: false, error: "Subagent child model readiness timed out." }), 30_000);
      deadline.unref();
      try {
        const mcpError = getMcpError?.();
        if (mcpError) throw new ReadinessError(mcpError);
        const tools = toolState();
        const { account, provider, model } = readiness.selection;
        const verifyAccount = async () => {
          let confirmed = ctx.modelRegistry.getRegisteredProviderConfig(provider);
          const response = await requestAccount(pi, "accounts:child-activate:v1", {
            session: ctx.sessionManager,
            provider,
            model,
            binding: account,
            refresh: readiness.refresh,
            signal,
            confirm() {
              confirmed = ctx.modelRegistry.getRegisteredProviderConfig(provider);
            },
          });
          if (response?.reply !== true) {
            throw new ReadinessError("Subagent child account binding could not be verified.");
          }
          signal.throwIfAborted();
          if (ctx.modelRegistry.getRegisteredProviderConfig(provider) !== confirmed) {
            throw new ReadinessError("Subagent child provider changed after account verification.");
          }
          return confirmed;
        };
        const initialConfig = account ? await verifyAccount() : undefined;
        const initialModel = ctx.model;
        const initialDefinition = JSON.stringify(initialModel);
        const pair = { provider: readiness.selection.provider, id: readiness.selection.model };
        const registry = ctx.modelRegistry;
        const manager = ctx.sessionManager;
        const sessionId = manager.getSessionId();
        const cwd = ctx.cwd;
        const trusted = ctx.isProjectTrusted();
        const nativeProvider = registry.getRegisteredNativeProvider(pair.provider);
        let providerConfig = account ? initialConfig : registry.getRegisteredProviderConfig(pair.provider);
        const assertContext = () => {
          signal.throwIfAborted();
          const currentTools = toolState();
          if (
            ctx.modelRegistry !== registry ||
            ctx.sessionManager !== manager ||
            manager.getSessionId() !== sessionId ||
            ctx.cwd !== cwd ||
            ctx.isProjectTrusted() !== trusted ||
            registry.getRegisteredNativeProvider(pair.provider) !== nativeProvider ||
            registry.getRegisteredProviderConfig(pair.provider) !== providerConfig ||
            JSON.stringify(currentTools) !== JSON.stringify(tools)
          )
            throw new ReadinessError("Subagent child context changed during model readiness.");
          return currentTools;
        };
        const assertInitialModel = () => {
          assertContext();
          if (ctx.model !== initialModel || JSON.stringify(ctx.model) !== initialDefinition) {
            throw new ReadinessError("Subagent child context changed during model readiness.");
          }
        };
        await registry.refresh({ providers: [pair.provider], allowNetwork: false, signal });
        if (settled) return;
        assertInitialModel();
        const registration = registry.find(pair.provider, pair.id);
        if (!registration) {
          throw new ReadinessError("Subagent child model is not registered as an exact chat model.");
        }
        const registeredDefinition = JSON.stringify(registration);
        const assertRegistration = () => {
          if (JSON.stringify(registry.find(pair.provider, pair.id)) !== registeredDefinition) {
            throw new ReadinessError("Subagent child registration changed during model readiness.");
          }
        };
        const available = await registry.getAvailableOfType("chat", pair.provider, { signal });
        if (settled) return;
        assertInitialModel();
        assertRegistration();
        if (!available.some((entry) => entry.provider === pair.provider && entry.id === pair.id)) {
          throw new ReadinessError(
            "Subagent child model is unavailable as an exact chat model with current credentials.",
          );
        }
        let selectedModel = ctx.model;
        if (
          !isChildModelPair(selectedModel) ||
          selectedModel.provider !== pair.provider ||
          selectedModel.id !== pair.id ||
          JSON.stringify(selectedModel) !== registeredDefinition
        ) {
          const selected = await pi.setModel(registration);
          if (settled) return;
          assertContext();
          assertRegistration();
          if (!selected) throw new ReadinessError("Subagent child could not select the exact requested model.");
          selectedModel = registration;
        }
        const assertSelected = () => {
          const currentTools = assertContext();
          assertRegistration();
          const model = ctx.model;
          if (
            model !== selectedModel ||
            !isChildModelPair(model) ||
            model.provider !== pair.provider ||
            model.id !== pair.id ||
            JSON.stringify(model) !== registeredDefinition
          )
            throw new ReadinessError("Subagent child model changed during exact initial selection.");
          return currentTools;
        };
        assertSelected();
        pi.setThinkingLevel(readiness.selection.thinkingLevel);
        assertSelected();
        if (account) {
          providerConfig = await verifyAccount();
          assertSelected();
        }
        const availableAfterSelection = await registry.getAvailableOfType("chat", pair.provider, { signal });
        if (settled) return;
        const selectedTools = assertSelected();
        if (!availableAfterSelection.some((entry) => entry.provider === pair.provider && entry.id === pair.id)) {
          throw new ReadinessError(
            "Subagent child model is unavailable as an exact chat model with current credentials.",
          );
        }
        publish({ ok: true, sources: selectedTools.sources, model: pair });
      } catch (error) {
        // Provider/auth errors can contain secrets and paths. Publish only bounded probe-owned diagnostics.
        publish({
          ok: false,
          error: error instanceof ReadinessError ? error.message : "Subagent child model readiness failed.",
        });
      } finally {
        if (deadline) clearTimeout(deadline);
        controller.abort();
      }
    });

    pi.on("session_shutdown", () => {
      publish({ ok: false, error: "Subagent child shut down before readiness completed." });
    });
  };
}

function writeReadinessFrame(fd: number, frame: string): void {
  fs.writeFileSync(fd, frame, "utf8");
}

function closeDescriptor(fd: number): void {
  try {
    fs.closeSync(fd);
  } catch {
    // The descriptor may already be closed after a failed write.
  }
}
