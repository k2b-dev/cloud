import { expect, test } from "bun:test";
import type { PulseSource } from "../../contracts";
import { lastDelivery, sourceStatus } from "./source-helpers";

const labels = {
  paused: "paused",
  throttled: "throttled",
  throttledDetail: "detail",
  error: "error",
  stale: "stale",
  healthy: "healthy",
  waiting: "waiting",
};
const source: PulseSource = {
  id: "Src001",
  baseId: "Base01",
  kind: "http_ingest",
  name: "Push",
  enabled: true,
  endpointUrl: null,
  bearerTokenConfigured: false,
  scrapeIntervalSeconds: null,
  metricFilters: [],
  revision: 1,
  expectEverySeconds: 3600,
  expectDailyBy: null,
  staleSince: null,
  status: {
    newestDataAt: null,
    throttled: false,
    throttledAt: null,
    refusedHistograms: [],
    skippedSummaries: 0,
    lastError: null,
    lastErrorAt: null,
  },
  lastSeenAt: null,
  lastError: null,
  lastErrorAt: null,
  createdAt: "2026-11-21T10:00:00.000Z",
  updatedAt: "2026-11-21T10:00:00.000Z",
};
const stale = { ...source, staleSince: "2026-11-21T11:00:00.000Z", status: { ...source.status, newestDataAt: "2026-11-21T09:00:00.000Z" } };

test("source status order: paused, throttled, error, stale, healthy, waiting", () => {
  expect(sourceStatus(source, labels).label).toBe("waiting");
  expect(sourceStatus({ ...source, lastSeenAt: "2026-11-21T09:00:00.000Z" }, labels).label).toBe("healthy");
  expect(sourceStatus(stale, labels)).toEqual({ label: "stale", tone: "warning" });
  const failing = { ...stale, status: { ...stale.status, lastError: "refused" } };
  expect(sourceStatus(failing, labels).label).toBe("error");
  const throttled = { ...failing, status: { ...failing.status, throttled: true } };
  expect(sourceStatus(throttled, labels).label).toBe("throttled");
  expect(sourceStatus({ ...throttled, enabled: false }, labels).label).toBe("paused");
});

test("a source turns overdue once the server's clock passes two of its intervals, and never while paused", () => {
  // a metrics source fetched every 60 s, last values at 10:41:00; the clock is the server time of each list answer
  const metrics: PulseSource = {
    ...source,
    kind: "metrics",
    scrapeIntervalSeconds: 60,
    status: { ...source.status, newestDataAt: "2026-11-25T10:41:00.000Z" },
  };
  let now = "2026-11-25T10:41:30.000Z";
  expect(lastDelivery(metrics, now)).toEqual({ at: "2026-11-25T10:41:00.000Z", overdue: false });
  // one fetch late is not yet overdue
  now = "2026-11-25T10:43:00.000Z";
  expect(lastDelivery(metrics, now).overdue).toBe(false);
  // past two intervals the next refresh shows it overdue
  now = "2026-11-25T10:43:01.000Z";
  expect(lastDelivery(metrics, now).overdue).toBe(true);
  expect(lastDelivery({ ...metrics, enabled: false }, now).overdue).toBe(false);
  // a push source follows its expected interval; the server's own mark counts at once; never delivered has no time
  expect(lastDelivery({ ...source, lastSeenAt: "2026-11-25T08:00:00.000Z" }, "2026-11-25T09:59:00.000Z").overdue).toBe(false);
  expect(lastDelivery({ ...source, lastSeenAt: "2026-11-25T08:00:00.000Z" }, "2026-11-25T10:00:01.000Z").overdue).toBe(true);
  expect(lastDelivery({ ...source, lastSeenAt: now, staleSince: now }, now).overdue).toBe(true);
  expect(lastDelivery(source, now)).toEqual({ at: null, overdue: false });
});
