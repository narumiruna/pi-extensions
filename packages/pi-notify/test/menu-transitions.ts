import type { TuiHarness } from "@narumitw/pi-tui-kit/testing";
import { expect, vi } from "vitest";

export function menuTransitions(tui: TuiHarness) {
  const transition = async (perform: () => unknown) => {
    const count = tui.openCount;
    const current = tui.resultPromise;
    perform();
    await current;
    expect(await tui.waitForOpen()).toBeGreaterThan(count);
    expect(tui.isOpen).toBe(true);
  };

  const confirmTest = async () => {
    // A mocked delivery can finish before its loader opens. Wait for the main menu instead.
    const count = tui.openCount;
    tui.press("tui.select.confirm");
    await vi.waitFor(
      () => {
        expect(tui.openCount).toBeGreaterThan(count);
        expect(tui.render().join("\n")).toContain("Destinations");
      },
      { interval: 1 },
    );
  };

  return { transition, confirmTest };
}
