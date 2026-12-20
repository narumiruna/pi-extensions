import type { runEditor } from "@narumitw/pi-tui-kit";
import { vi } from "vitest";

// Reuse the scripted title, prefill and deferred responses in workflow tests.
// Real dialog tests run separately, without this mock.
vi.mock("@narumitw/pi-tui-kit", async (importOriginal) => {
  const kit = await importOriginal<typeof import("@narumitw/pi-tui-kit")>();
  const scripted: typeof runEditor = async (ctx, options) => {
    const value = await ctx.ui.editor(options.title, options.prefill);
    return value === undefined ? { kind: "closed", reason: "back" } : { kind: "submitted", value };
  };
  return { ...kit, runEditor: scripted };
});
