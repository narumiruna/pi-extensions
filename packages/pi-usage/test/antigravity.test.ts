import { describe, expect, it } from "vitest";
import {
  formatProviderStates,
  formatUsageReport,
  formatUsageStatusline,
  formatUsageStatuslineWithCountdown,
} from "../src/format.js";
import { normalizeAntigravityUsagePayload } from "../src/providers/antigravity.js";

describe("antigravity usage provider", () => {
  const samplePayload = {
    status: "SUCCESS",
    command: {
      name: "usage",
      data: {
        groups: [
          {
            name: "Gemini Models",
            buckets: [
              {
                id: "gemini-weekly",
                name: "Weekly Limit Remaining",
                window: "weekly",
                remaining_fraction: 0.9686,
                reset_time: "2026-12-28T17:24:55Z",
              },
              {
                id: "gemini-5h",
                name: "Five Hour Limit Remaining",
                window: "5h",
                remaining_fraction: 0.94,
                reset_time: "2026-12-26T02:09:39Z",
              },
            ],
          },
          {
            name: "Claude and GPT models",
            buckets: [
              {
                id: "3p-weekly",
                name: "Weekly Limit Remaining",
                window: "weekly",
                remaining_fraction: 0.7798,
                reset_time: "2027-01-01T00:15:32Z",
              },
              {
                id: "3p-5h",
                name: "Five Hour Limit Remaining",
                window: "5h",
                remaining_fraction: 1,
              },
            ],
          },
        ],
      },
    },
  };

  it("normalizes 5h and weekly buckets with Unix-second resetsAt", () => {
    const report = normalizeAntigravityUsagePayload(samplePayload, 1_700_000_000_000);
    expect(report.providerId).toBe("antigravity");
    expect(report.providerName).toBe("Antigravity");
    expect(report.buckets).toHaveLength(4);

    // 5h is sorted before weekly within each group
    const gemini5h = report.buckets[0];
    expect(gemini5h?.id).toBe("gemini-5h");
    expect(gemini5h?.windowMinutes).toBe(300);
    expect(gemini5h?.remaining).toBe(94);
    expect(gemini5h?.used).toBe(6);
    expect(gemini5h?.resetsAt).toBe(Math.floor(Date.parse("2026-12-26T02:09:39Z") / 1000));

    const geminiWeekly = report.buckets[1];
    expect(geminiWeekly?.id).toBe("gemini-weekly");
    expect(geminiWeekly?.windowMinutes).toBe(10_080);
    expect(geminiWeekly?.remaining).toBe(96.9);
  });

  it("uses window tags for buckets without a name or ID", () => {
    const buckets = [
      { window: "weekly", remaining_fraction: 0.7 },
      { window: "5h", remaining_fraction: 0.12 },
      { window: "daily", remaining_fraction: 0.4 },
      { window: "weekly" },
    ];
    const groups = [{ name: "Gemini Models", buckets }];
    const report = normalizeAntigravityUsagePayload({ command: { name: "usage", data: { groups } } }, 0);
    expect(report.buckets).toMatchObject([
      { id: "gemini-models:5h", label: "5h limit" },
      { id: "gemini-models:weekly", label: "Weekly limit" },
      { id: "gemini-models:daily", label: "daily" },
    ]);
    expect(formatUsageStatusline(report)).toBe("agy gemini-models 5h:12% · wk:70%");
  });

  it("sorts unfamiliar window names after both standard windows", () => {
    const buckets = ["weekly", "constructor", "5h", "toString"].map((window) => ({ window, remaining_fraction: 0.5 }));
    const groups = [{ name: "Models", buckets }];
    const report = normalizeAntigravityUsagePayload({ command: { name: "usage", data: { groups } } }, 0);
    expect(report.buckets.map((bucket) => bucket.label)).toEqual([
      "5h limit",
      "Weekly limit",
      "constructor",
      "toString",
    ]);
  });

  it("rounds quota percentages once so remaining and used add up to the limit", () => {
    const buckets = [
      { id: "gemini-5h", window: "5h", remaining_fraction: 0.7805 },
      { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.0005 },
    ];
    const groups = [{ name: "Gemini Models", buckets }];
    const report = normalizeAntigravityUsagePayload({ command: { name: "usage", data: { groups } } }, 0);
    expect(report.buckets).toMatchObject([
      { remaining: 78.1, used: 21.9, limit: 100 },
      { remaining: 0.1, used: 99.9, limit: 100 },
    ]);
  });

  it("schedules countdown repaints only for visible Antigravity windows", () => {
    const report = normalizeAntigravityUsagePayload(samplePayload, 0);
    const hidden = { countdown: "" };
    const refreshAt = Date.parse("2026-12-26T02:09:39Z");
    expect(formatUsageStatuslineWithCountdown(report, undefined, 0, true, "remaining", hidden)).toEqual({
      value: "agy 3rd-party 5h:100%",
      hasCountdown: false,
      refreshAt,
    });
    const onlyResets = { ...report, buckets: report.buckets.filter((bucket) => bucket.resetsAt !== undefined) };
    expect(formatUsageStatuslineWithCountdown(onlyResets, undefined, 0, true, "remaining", hidden)).toEqual({
      value: undefined,
      hasCountdown: false,
      refreshAt,
    });
    expect(formatUsageStatuslineWithCountdown(report, undefined, 0)).toMatchObject({ hasCountdown: true, refreshAt });
  });

  it.each([{ template: "{provider}" }, { template: "" }, { countdown: "{window}:{value}" }])(
    "skips minute updates when the template hides resets: %j",
    (display) => {
      const report = normalizeAntigravityUsagePayload(samplePayload, 0);
      const status = formatUsageStatuslineWithCountdown(report, undefined, 0, true, "remaining", display);
      expect(status.hasCountdown).toBe(false);
      expect(status.nextChangeAt).toBeUndefined();
      expect(status.refreshAt).toBe(display.countdown ? Date.parse("2026-12-26T02:09:39Z") : undefined);
    },
  );

  it("keeps a provider-only status until the last visible window disappears", () => {
    const report = normalizeAntigravityUsagePayload(samplePayload, 0);
    const display = { template: "{provider}", window: "" };
    expect(formatUsageStatuslineWithCountdown(report, undefined, 0, true, "remaining", display)).toEqual({
      value: "agy",
      hasCountdown: false,
      nextChangeAt: Date.parse("2027-01-01T00:15:32Z"),
    });
  });

  it("rejects non-usage payloads and error statuses", () => {
    expect(() => normalizeAntigravityUsagePayload({ status: "ERROR" }, 0)).toThrow(/status ERROR/);
    expect(() => normalizeAntigravityUsagePayload({ status: "SUCCESS", command: { name: "models" } }, 0)).toThrow(
      /not a \/usage/,
    );
  });

  it("shows the remaining percentage and available resets under each pool in /usage", () => {
    const report = normalizeAntigravityUsagePayload(samplePayload, 0);
    const menu = formatProviderStates([
      {
        providerId: report.providerId,
        providerName: report.providerName,
        displayState: "current",
        status: "ready",
        report,
      },
    ]);
    const lines = menu.split("\n").slice(-6);
    expect(lines).toEqual([
      "Gemini Models:",
      expect.stringMatching(/^5h limit: +94% left \(resets \d\d:\d\d/),
      expect.stringMatching(/^Weekly limit: +96\.9% left \(resets \d\d:\d\d/),
      "Claude and GPT models:",
      expect.stringMatching(/^5h limit: +100% left$/),
      expect.stringMatching(/^Weekly limit: +78% left \(resets \d\d:\d\d/),
    ]);
  });

  it("strips the window from a generated ID even when the next bucket has an explicit ID", () => {
    const group = {
      name: "Gemini Models",
      buckets: [
        { id: "gemini-weekly", window: "weekly", remaining_fraction: 0.7 },
        { name: "Five Hour Limit", window: "5h", remaining_fraction: 0.12 },
      ],
    };
    const report = normalizeAntigravityUsagePayload({ command: { name: "usage", data: { groups: [group] } } }, 0);
    expect(formatUsageStatusline(report)).toBe("agy gemini-models 5h:12% · wk:70%");
    expect(formatUsageStatusline(report, undefined, 0, true, "remaining", { separator: " / " })).toBe(
      "agy gemini-models 5h:12% / wk:70%",
    );
  });

  it("keeps distinct pools separate when their display names produce the same slug", () => {
    const groups = [
      { name: "Team A", buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: 0.5 }] },
      { name: "Team-A", buckets: [{ id: "3p-5h", window: "5h", remaining_fraction: 0 }] },
    ];
    const report = normalizeAntigravityUsagePayload({ command: { name: "usage", data: { groups } } }, 0);
    expect(formatUsageStatusline(report)).toBe("agy gemini 5h:50% · 3rd-party 5h:0%");
  });

  it("qualifies identical menu headings with the pool labels", () => {
    const groups = samplePayload.command.data.groups.map((group) => ({ ...group, name: "Models" }));
    const report = normalizeAntigravityUsagePayload({ command: { name: "usage", data: { groups } } }, 0);
    const menu = formatUsageReport(report, "current");
    expect(menu).toMatch(/Models \(gemini\):\n5h limit: +94% left/);
    expect(menu).toMatch(/Models \(3rd-party\):\n5h limit: +100% left/);
  });

  it("formats statusline with gemini and 3rd-party groups", () => {
    const report = normalizeAntigravityUsagePayload(samplePayload, 0);
    const line = formatUsageStatusline(report, undefined);
    expect(line).toBeDefined();
    expect(line).toContain("agy");
    expect(line).toContain("gemini");
    expect(line).toContain("3rd-party");
    expect(line).toContain("94%");
    expect(line).toContain("78%");
  });
});
