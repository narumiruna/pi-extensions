import { describe, expect, it } from "vitest";
import { formatUsageStatusline } from "../src/format.js";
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

  it("rejects non-usage payloads and error statuses", () => {
    expect(() => normalizeAntigravityUsagePayload({ status: "ERROR" }, 0)).toThrow(/status ERROR/);
    expect(() => normalizeAntigravityUsagePayload({ status: "SUCCESS", command: { name: "models" } }, 0)).toThrow(
      /not a \/usage/,
    );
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
