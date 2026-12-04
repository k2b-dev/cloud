import { describe, expect, test } from "bun:test";
import { BAR_MINUTES, buildOverviewSignals, groupBars, type OverviewSignalInput, overviewVerdict } from "./overview";
import { TELEMETRY_RANGES } from "./telemetry/contracts";

const healthyInput = (overrides: Partial<OverviewSignalInput> = {}): OverviewSignalInput => ({
  range: "24h",
  jobsWindow: "24h",
  offlineApps: [],
  serverErrors: 0,
  rateLimited: 0,
  failedRuns: 0,
  stuckRuns: 0,
  logErrors: 0,
  unavailable: {},
  ...overrides,
});

describe("observability overview triage", () => {
  test("keeps a healthy system empty and explicit", () => {
    const signals = buildOverviewSignals(healthyInput());
    expect(signals).toEqual([]);
    expect(overviewVerdict(signals)).toMatchObject({ tone: "ok", label: "No active incidents" });
  });

  test("orders critical issues before unavailable and warning signals", () => {
    const signals = buildOverviewSignals(
      healthyInput({
        offlineApps: ["mail", "grids", "contacts", "spaces", "files"],
        serverErrors: 3,
        failedRuns: 2,
        rateLimited: 4,
        unavailable: { logs: "connection refused" },
      }),
    );

    expect(signals.map((signal) => signal.id)).toEqual([
      "offline-apps",
      "server-errors",
      "unavailable-logs",
      "failed-runs",
      "rate-limited",
    ]);
    expect(signals[0]?.detail).toBe("mail, grids, contacts, spaces and 1 more");
    expect(overviewVerdict(signals)).toMatchObject({ tone: "error", label: "Needs attention" });
  });

  test("does not mistake missing observability data for a healthy system", () => {
    const signals = buildOverviewSignals(healthyInput({ unavailable: { telemetry: "query timed out" } }));
    expect(overviewVerdict(signals)).toEqual({
      tone: "degraded",
      label: "Visibility degraded",
      description: "1 signal source could not be read.",
    });
  });

  test("each signal leads to the v2 page that looks at it, in the overview's window", () => {
    const signals = buildOverviewSignals(
      healthyInput({ range: "6h", jobsWindow: "12h", serverErrors: 1, stuckRuns: 1, failedRuns: 1, unavailable: { runs: "down" } }),
    );
    expect(Object.fromEntries(signals.map((signal) => [signal.id, signal.href]))).toEqual({
      "server-errors": "/admin/observability/telemetry?range=6h&only=errors",
      "stuck-runs": "/admin/observability/runs?kind=job&status=running&time=last-12h",
      "unavailable-runs": "/admin/observability/runs?kind=job&time=last-12h",
      "failed-runs": "/admin/observability/runs?kind=job&status=failed&time=last-12h",
    });
  });
});

describe("the hero's bars", () => {
  test("sum the intervals back from the newest, so the last bar ends now and only the oldest may be short", () => {
    expect(groupBars([1, 2, 3, 4, 5, 6, 7], 3)).toEqual([1, 9, 18]);
    expect(groupBars([], 4)).toEqual([]);
    expect(groupBars([5, 0, 2], 1)).toEqual([5, 0, 2]);
  });

  test("every window falls into whole intervals per bar and a count of bars the eye can read", () => {
    for (const [range, { hours, bucketSeconds }] of Object.entries(TELEMETRY_RANGES)) {
      const minutes = BAR_MINUTES[range as keyof typeof BAR_MINUTES];
      const intervals = (hours * 3_600) / bucketSeconds;
      const bars = groupBars(
        Array.from({ length: intervals }, () => 1),
        (minutes * 60) / bucketSeconds,
      );
      expect({ range, whole: (minutes * 60) % bucketSeconds, bars: bars.length >= 12 && bars.length <= 30 }).toEqual({
        range,
        whole: 0,
        bars: true,
      });
      expect(bars.reduce((sum, value) => sum + value, 0)).toBe(intervals);
    }
  });
});

describe("whom a signal is about", () => {
  test("names the objects and their time where the page knows them, else keeps the general words", () => {
    const input = { ...healthyInput({ offlineApps: ["Pulse"], failedRuns: 14, stuckRuns: 1 }) };
    const named = buildOverviewSignals(
      { ...input, who: { "offline-apps": "Pulse seit 10:40", "stuck-runs": "Suchindex seit 40 Min." } },
      "de",
    );
    expect(named.find((signal) => signal.id === "offline-apps")?.detail).toBe("Pulse seit 10:40");
    expect(named.find((signal) => signal.id === "stuck-runs")?.detail).toBe("Suchindex seit 40 Min.");
    // no names for the failed runs: the signal keeps its window
    expect(named.find((signal) => signal.id === "failed-runs")?.detail).toBe("in den letzten 24h");
  });
});
