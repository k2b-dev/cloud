import type { StatusTone } from "@k2b/ui";
import { defineListQuery, field, type ListQueryStateOf } from "@k2b/ui/v2/list-query";
import { type GatewayOpsMessages, gatewayOpsMessages } from "../messages";
import { DEFAULT_TELEMETRY_RANGE, TELEMETRY_RANGES, type TelemetryRange } from "./telemetry/contracts";

/** From this share of errors a failing route stands in red: one request in fifty fails. */
export const BAD_ROUTE_SHARE = 0.02;

export type OverviewSignalSeverity = "critical" | "warning" | "unavailable";

export type OverviewSignal = {
  id: string;
  severity: OverviewSignalSeverity;
  icon: string;
  title: string;
  detail: string;
  href: string;
};

export type OverviewVerdict = {
  tone: StatusTone;
  label: string;
  description: string;
};

export type OverviewSignalInput = {
  range: string;
  jobsWindow: string;
  offlineApps: string[];
  serverErrors: number;
  rateLimited: number;
  failedRuns: number;
  stuckRuns: number;
  logErrors: number;
  unavailable: Partial<Record<"apps" | "telemetry" | "runs" | "logs", string>>;
  /**
   * Who a signal is about, where the page knows it: the offline apps with their time ("Pulse seit 10:40"), the failed
   * runs by name, the stuck run with how long it stands. Without it a signal says its general detail.
   */
  who?: Partial<Record<"offline-apps" | "failed-runs" | "stuck-runs", string>>;
};

const summarizeApps = (apps: string[], locale?: string): string => {
  const { t } = gatewayOpsMessages.resolve([locale ?? "en"]);
  const visible = apps.slice(0, 4);
  const remaining = apps.length - visible.length;
  return remaining > 0 ? `${visible.join(", ")} ${t.moreItems({ count: remaining })}` : visible.join(", ");
};

/** Turn independent aggregates into a short, priority-ordered operator queue. */
export const buildOverviewSignals = (input: OverviewSignalInput, locale = "en"): OverviewSignal[] => {
  const { t } = gatewayOpsMessages.resolve([locale]);
  const signals: OverviewSignal[] = [];

  if (input.offlineApps.length > 0) {
    signals.push({
      id: "offline-apps",
      severity: "critical",
      icon: "ti ti-plug-connected-x",
      title: t.appsOfflineTitle({ count: input.offlineApps.length }),
      detail: input.who?.["offline-apps"] ?? summarizeApps(input.offlineApps, locale),
      href: "/admin/apps",
    });
  }
  if (input.serverErrors > 0) {
    signals.push({
      id: "server-errors",
      severity: "critical",
      icon: "ti ti-alert-circle",
      title: t.serverErrorCount({ count: input.serverErrors }),
      detail: t.http5xxInRange({ range: input.range }),
      href: `/admin/observability/telemetry?range=${input.range}&only=errors`,
    });
  }
  if (input.stuckRuns > 0) {
    signals.push({
      id: "stuck-runs",
      severity: "critical",
      icon: "ti ti-clock-exclamation",
      title: t.stuckRunsTitle({ count: input.stuckRuns }),
      detail: input.who?.["stuck-runs"] ?? t.stuckRunsDetail,
      href: `/admin/observability/runs?kind=job&status=running&time=last-${input.jobsWindow}`,
    });
  }

  const unavailableSignals = [
    ["apps", t.appHealthUnavailable, "/admin/apps"],
    ["telemetry", t.trafficSignalsUnavailable, `/admin/observability/telemetry?range=${input.range}`],
    ["runs", t.runSignalsUnavailable, `/admin/observability/runs?kind=job&time=last-${input.jobsWindow}`],
    ["logs", t.logSignalsUnavailable, "/admin/observability/logs"],
  ] as const;
  for (const [source, title, href] of unavailableSignals) {
    const detail = input.unavailable[source];
    if (!detail) continue;
    signals.push({
      id: `unavailable-${source}`,
      severity: "unavailable",
      icon: "ti ti-database-off",
      title,
      detail,
      href,
    });
  }

  if (input.failedRuns > 0) {
    signals.push({
      id: "failed-runs",
      severity: "warning",
      icon: "ti ti-x",
      title: t.failedRunsTitle({ count: input.failedRuns }),
      detail: input.who?.["failed-runs"] ?? t.failedRunsDetail({ window: input.jobsWindow }),
      href: `/admin/observability/runs?kind=job&status=failed&time=last-${input.jobsWindow}`,
    });
  }
  if (input.rateLimited > 0) {
    signals.push({
      id: "rate-limited",
      severity: "warning",
      icon: "ti ti-hand-stop",
      title: t.rateLimitedTitle({ count: input.rateLimited }),
      detail: t.http429InRange({ range: input.range }),
      href: `/admin/observability/telemetry?range=${input.range}`,
    });
  }
  if (input.logErrors > 0) {
    signals.push({
      id: "log-errors",
      severity: "warning",
      icon: "ti ti-file-alert",
      title: t.loggedErrorsTitle({ count: input.logErrors }),
      detail: t.loggedErrorsDetail,
      href: "/admin/observability/logs?level=error",
    });
  }

  return signals;
};

export const overviewVerdict = (signals: OverviewSignal[], locale = "en"): OverviewVerdict => {
  const { t } = gatewayOpsMessages.resolve([locale]);
  const critical = signals.filter((signal) => signal.severity === "critical").length;
  const unavailable = signals.filter((signal) => signal.severity === "unavailable").length;
  const warning = signals.filter((signal) => signal.severity === "warning").length;

  if (critical > 0) {
    return {
      tone: "error",
      label: t.needsAttention,
      description: t.criticalSignalsDetected({ critical, unavailable }),
    };
  }
  if (unavailable > 0) {
    return {
      tone: "degraded",
      label: t.visibilityDegraded,
      description: t.unavailableSourcesDescription({ count: unavailable }),
    };
  }
  if (warning > 0) {
    return {
      tone: "warning",
      label: t.reviewSignals,
      description: t.warningSignalsDescription({ count: warning }),
    };
  }
  return {
    tone: "ok",
    label: t.noActiveIncidents,
    description: t.noActiveIncidentsDescription,
  };
};

export const OVERVIEW_PATH = "/admin/observability";

const rangeLabel = (t: GatewayOpsMessages, range: TelemetryRange): string =>
  ({
    "1h": t.lastHour,
    "6h": t.lastHours({ count: 6 }),
    "24h": t.lastHours({ count: 24 }),
    "7d": t.lastDays({ count: 7 }),
    "30d": t.lastDays({ count: 30 }),
  })[range];

/** What one bar of the hero covers per window, in minutes: a bar count the eye can read (12 to 30 bars). */
export const BAR_MINUTES: Record<TelemetryRange, number> = { "1h": 5, "6h": 15, "24h": 60, "7d": 360, "30d": 1440 };

/**
 * Sums the window's intervals into the hero's bars, `size` intervals per bar, counted back from the newest so the last
 * bar ends now. The oldest bar may cover fewer intervals.
 */
export const groupBars = (values: number[], size: number): number[] => {
  const step = Math.max(1, Math.floor(size));
  const bars: number[] = [];
  for (let end = values.length; end > 0; end -= step) {
    bars.unshift(values.slice(Math.max(0, end - step), end).reduce((sum, value) => sum + value, 0));
  }
  return bars;
};

/** The windows the overview offers, in the order of their length, each with its words. */
export const overviewRanges = (locale: string): { value: TelemetryRange; label: string }[] => {
  const { t } = gatewayOpsMessages.resolve([locale]);
  return (Object.keys(TELEMETRY_RANGES) as TelemetryRange[]).map((value) => ({ value, label: rangeLabel(t, value) }));
};

/** The overview's one declaration: the window its figures, signals and charts cover, as Telemetry names it (`range`). */
export const overviewQuery = (locale: string) => {
  const { t } = gatewayOpsMessages.resolve([locale]);
  return defineListQuery({
    key: "gateway-ops.overview",
    fields: {
      range: field.timeRange({
        label: t.timeRange,
        common: true,
        custom: false,
        presets: overviewRanges(locale),
        required: { kind: "preset", preset: DEFAULT_TELEMETRY_RANGE },
      }),
    },
    // the overview lists nothing the person orders; its signals come by weight
    sort: { fixed: { field: "weight", direction: "desc", label: t.signals } },
  });
};

export type OverviewQuery = ReturnType<typeof overviewQuery>;
export type OverviewState = ListQueryStateOf<OverviewQuery>;

/** The address of a window: the default window is the bare overview. */
export const overviewHref = (query: OverviewQuery, state: OverviewState) => {
  const text = query.serialize(state).toString();
  return text ? `${OVERVIEW_PATH}?${text}` : OVERVIEW_PATH;
};
