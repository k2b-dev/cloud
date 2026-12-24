import type { PulseSource } from "../../contracts";

export const normalizeEndpointInput = (value: string): string =>
  /^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`;

export const formatIngestCounts = (counts: { metrics: number; events: number; states: number }): string =>
  [
    `${counts.metrics} metric${counts.metrics === 1 ? "" : "s"}`,
    `${counts.events} event${counts.events === 1 ? "" : "s"}`,
    `${counts.states} state${counts.states === 1 ? "" : "s"}`,
  ].join(", ");

export const parseScrapeInterval = (value: string | null | undefined): number => {
  const parsed = Number(value?.trim() || "60");
  if (!Number.isFinite(parsed)) return 60;
  return Math.min(86_400, Math.max(60, Math.ceil(parsed / 60) * 60));
};

/**
 * When a source's last values came, and whether it is overdue at `now` (the server time of the list's last answer):
 * its last values are older than two of its intervals (scrape interval, or the interval a push source is expected
 * at), so one fetch a few seconds late is not red; or the server marked it as not delivering. A paused source is
 * never overdue; one that never delivered has no time.
 */
export const lastDelivery = (source: PulseSource, now: string): { at: string | null; overdue: boolean } => {
  const at = source.status.newestDataAt ?? source.lastSeenAt;
  if (!at || !source.enabled) return { at, overdue: false };
  const every = source.kind === "metrics" ? source.scrapeIntervalSeconds : source.expectEverySeconds;
  const late = every !== null && Date.parse(now) - Date.parse(at) > 2 * every * 1000;
  return { at, overdue: source.staleSince !== null || late };
};

export const sourceKindIcon = (kind: PulseSource["kind"]): string => {
  if (kind === "http_ingest") return "ti ti-webhook";
  if (kind === "metrics") return "ti ti-plug";
  return "ti ti-database-share";
};

type SourceStatusLabels = {
  paused: string;
  error: string;
  stale: string;
  healthy: string;
  waiting: string;
  throttled: string;
  throttledDetail: string;
};
export type SourceStatusTone = "ok" | "warning" | "error" | "neutral";

/**
 * One status per source, most urgent first: a throttled base refuses values even when its last scrape worked,
 * and a source that missed its expected delivery is stale even though its older data was fine.
 */
export const sourceStatus = (
  source: PulseSource,
  labels: SourceStatusLabels,
): { label: string; tone: SourceStatusTone; title?: string } => {
  if (!source.enabled) return { label: labels.paused, tone: "neutral" };
  if (source.status.throttled) return { label: labels.throttled, tone: "warning", title: labels.throttledDetail };
  if (source.status.lastError) return { label: labels.error, tone: "error" };
  if (source.staleSince) return { label: labels.stale, tone: "warning" };
  if (source.status.newestDataAt || source.lastSeenAt) return { label: labels.healthy, tone: "ok" };
  return { label: labels.waiting, tone: "warning" };
};
