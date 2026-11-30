import { type AuthContext, getLocale, getTimeZone } from "@k2b/cloud/server";
import { logging, TRACE_STUCK_AFTER_MS, type TraceWindow, trace } from "@k2b/cloud/services";
import { AdminLayout } from "@k2b/cloud/ssr";
import { text } from "@k2b/stdlib";
import { ssr } from "../config";
import { gatewayOpsMessages } from "../messages";
import { observabilityAdminNav } from "./_components/admin-nav";
import { INFRA_HREF } from "./_components/InfrastructureTabs";
import { readAttention, readHealth } from "./_components/ObservabilityArea";
import type { FailingRoute, OverviewApp } from "./_components/OverviewScreen";
import OverviewScreen from "./_components/OverviewScreen.island";
import { readInfraStates } from "./infrastructure/sections";
import { BAD_ROUTE_SHARE, BAR_MINUTES, buildOverviewSignals, groupBars, overviewQuery, overviewVerdict } from "./overview";
import { runDurationFormatter } from "./runs/_components/duration";
import { TELEMETRY_RANGES } from "./telemetry/contracts";
import { getTelemetryAppTotals, getTelemetryOverview, getTelemetryTimeseries, listTelemetryRoutes } from "./telemetry/service";

/** Routes the overview lists; Telemetry lists them all. */
const FAILING_ROUTES = 5;
/** Runs the failed and stuck signals read to name whom they are about. */
const RUN_NAMES = 20;

/** Reports a source that could not be read instead of rendering it as zero. */
const settled = async <T,>(load: () => Promise<T>, fallback: T): Promise<{ value: T; error: string | null }> => {
  try {
    return { value: await load(), error: null };
  } catch (error) {
    return { value: fallback, error: error instanceof Error ? error.message : String(error) };
  }
};

const iconOf = (icon: string | undefined) => icon?.replace(/^ti\s+(ti-)?/, "") || "apps";

/**
 * Operations at a glance on v2: the server errors with their history as the hero and the key figures beside them, the
 * signals that need someone, the failing routes and the log severity; beside them the services and the apps with
 * their state and requests.
 */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const timeZone = getTimeZone(c);
  const { t } = gatewayOpsMessages.resolve([locale]);
  const number = (value: number) => value.toLocaleString(locale);
  const query = overviewQuery(locale);
  const { state } = query.parse(new URL(c.req.url).searchParams);
  const range = state.filters.range.kind === "preset" ? state.filters.range.preset : "24h";
  // jobs keep no six-hour window: the next longer one
  const jobsWindow: TraceWindow = range === "6h" ? "12h" : range;

  const [health, telemetry, telemetryTimeseries, failingRoutes, appTotals, logSummary, logTimeseries, jobStats, attention, infra] =
    await Promise.all([
      // the health the area shares for 30 s (its sidebar dots read the same), not a second build per load
      settled(() => readHealth(), null),
      settled(() => getTelemetryOverview({ range }), null),
      settled(() => getTelemetryTimeseries({ range }), []),
      settled(() => listTelemetryRoutes({ range }, "errorRate", { errorsOnly: true, slowOnly: false }), []),
      // each app's requests in the window: one grouped read, one row per app that answered
      settled(() => getTelemetryAppTotals(range), null),
      settled(() => logging.summary(), null),
      settled(() => logging.timeseries({ sinceHours: TELEMETRY_RANGES[range].hours }), []),
      settled(() => trace.stats({ filter: { window: jobsWindow } }), null),
      readAttention(),
      // The three services' states: a probe of Postgres, Valkey and NATS, each bounded by the first picture's budget and
      // shared by the area's pages for 30 s, so a call probes them at most once per 30 s per process.
      readInfraStates(),
    ]);

  const offlineApps = health.value?.apps.filter((app) => app.status !== "ok") ?? [];
  const now = new Date();
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", timeZone });
  const duration = runDurationFormatter(locale);
  // Who the run signals are about: the newest failed and stuck runs by name, read only when there are any (at most
  // RUN_NAMES spans each, one count and one page per read). A read that fails leaves the signal its general words.
  const [failedSpans, openSpans] = await Promise.all([
    (jobStats.value?.failed ?? 0) > 0
      ? trace.list({ page: 1, perPage: RUN_NAMES, offset: 0 }, { filter: { window: jobsWindow, status: "error" } }).catch(() => null)
      : null,
    (jobStats.value?.stuck ?? 0) > 0
      ? trace.list({ page: 1, perPage: RUN_NAMES, offset: 0 }, { filter: { window: jobsWindow, active: true } }).catch(() => null)
      : null,
  ]);
  const namesOf = (spans: { name: string }[]) => {
    const counts = new Map<string, number>();
    for (const span of spans) counts.set(span.name, (counts.get(span.name) ?? 0) + 1);
    const names = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => (count > 1 ? `${name} ${number(count)}` : name));
    return names.length > 2 ? `${names.slice(0, 2).join(", ")} +${names.length - 2}` : names.join(", ");
  };
  const stuck = openSpans?.spans
    .filter((span) => now.getTime() - new Date(span.startedAt).getTime() > TRACE_STUCK_AFTER_MS)
    .sort((a, b) => a.startedAt.localeCompare(b.startedAt))[0];
  const who = {
    "offline-apps": offlineApps.length
      ? offlineApps
          .slice(0, 3)
          .map((app) =>
            app.online ? app.name || app.id : t.offlineSince({ name: app.name || app.id, time: clock.format(new Date(app.lastSeenAt)) }),
          )
          .join(", ") + (offlineApps.length > 3 ? ` +${offlineApps.length - 3}` : "")
      : undefined,
    "failed-runs": failedSpans?.spans.length ? namesOf(failedSpans.spans) : undefined,
    "stuck-runs": stuck
      ? t.stuckFor({ name: stuck.name, duration: duration(now.getTime() - new Date(stuck.startedAt).getTime()) ?? "" })
      : undefined,
  };
  const signals = buildOverviewSignals(
    {
      range,
      jobsWindow,
      offlineApps: offlineApps.map((app) => app.name || app.id),
      who,
      serverErrors: telemetry.value?.serverErrors ?? 0,
      rateLimited: telemetry.value?.rateLimited ?? 0,
      failedRuns: jobStats.value?.failed ?? 0,
      stuckRuns: jobStats.value?.stuck ?? 0,
      logErrors: logSummary.value?.errors24h ?? 0,
      unavailable: {
        apps: health.error ?? undefined,
        telemetry: telemetry.error ?? telemetryTimeseries.error ?? failingRoutes.error ?? undefined,
        runs: jobStats.error ?? undefined,
        logs: logSummary.error ?? logTimeseries.error ?? undefined,
      },
    },
    locale,
  );
  const verdict = overviewVerdict(signals, locale);
  const telemetryHref = `/admin/observability/telemetry?range=${range}`;
  const share = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });
  const day = new Intl.DateTimeFormat(locale, { day: "numeric", month: "numeric", timeZone });
  const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone });

  // The hero: the server errors of the window with their real history, summed into bars the eye can read. A figure
  // that could not be read says so instead of showing zero.
  const window = t.windowShort({ range });
  const intervalMinutes = TELEMETRY_RANGES[range].bucketSeconds / 60;
  const bars = groupBars(
    telemetryTimeseries.value.map((point) => point.serverErrors),
    BAR_MINUTES[range] / intervalMinutes,
  );
  const firstAt = telemetryTimeseries.value[0]?.at;
  const startOf = (at: Date) =>
    range === "7d" || range === "30d"
      ? day.format(at)
      : dayKey.format(at) === dayKey.format(now)
        ? clock.format(at)
        : `${t.yesterday} ${clock.format(at)}`;
  const hero = {
    value: telemetry.value ? number(telemetry.value.serverErrors) : "—",
    label: t.serverErrorsIn({ window }),
    meta: telemetry.value
      ? t.shareOfRequests({
          rate: share.format(telemetry.value.requests > 0 ? telemetry.value.serverErrors / telemetry.value.requests : 0),
          requests: number(telemetry.value.requests),
        })
      : t.unavailable,
    href: `${telemetryHref}&only=errors`,
    bars,
    barsLabel: t.serverErrorsTrend({
      total: number(bars.reduce((sum, value) => sum + value, 0)),
      peak: number(Math.max(0, ...bars)),
    }),
    caption: [
      firstAt ? startOf(new Date(firstAt)) : "",
      t.serverErrorsPer({ per: t.perInterval({ minutes: BAR_MINUTES[range] }) }),
      t.now,
    ] as [string, string, string],
  };
  // the key figures beside the hero: the apps, the runs and the log volume a person reads it against
  const figures = [
    {
      label: t.appsOnline,
      // an app that needs a look still answers: only an offline one is missing, as in the side column
      value: health.value ? number(health.value.apps.filter((app) => app.status === "ok" || app.online).length) : "—",
      note: health.value ? t.ofTotal({ total: number(health.value.apps.length) }) : t.unavailable,
    },
    {
      label: t.runs,
      value: jobStats.value ? number(jobStats.value.runs) : "—",
      note: !jobStats.value
        ? t.unavailable
        : jobStats.value.p95DurationMs === null
          ? t.windowShort({ range: jobsWindow })
          : `p95 ${text.pprintDurationMs(jobStats.value.p95DurationMs, { locale })}`,
    },
    {
      label: t.logEntries,
      value: logSummary.value ? number(logSummary.value.total24h) : "—",
      note: logSummary.value ? t.windowShort({ range: "24h" }) : t.unavailable,
      wide: true,
    },
  ];

  const logInterval =
    logTimeseries.value.length > 1
      ? (logTimeseries.value[1]!.at.getTime() - logTimeseries.value[0]!.at.getTime()) / 60_000
      : TELEMETRY_RANGES[range].bucketSeconds / 60;
  const warnings = logTimeseries.value.map((point) => point.warn);
  const errors = logTimeseries.value.map((point) => point.error);
  const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
  const logs = {
    warnings,
    errors,
    totals: { warnings: number(sum(warnings)), errors: number(sum(errors)) },
    per: t.perInterval({ minutes: Math.round(logInterval) }),
    href: `/admin/observability/logs?time=last-${range}`,
    error: logTimeseries.error,
  };

  // names, signs and colours of the apps come from the health snapshot the page already read
  const appOf = (id: string) => {
    const app = health.value?.apps.find((candidate) => candidate.id === id);
    return { label: app?.name || id, icon: iconOf(app?.icon), color: app?.accent };
  };
  const rate = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const routes = {
    error: failingRoutes.error,
    href: `${telemetryHref}&only=errors`,
    rows: failingRoutes.value.slice(0, FAILING_ROUTES).map(
      (row): FailingRoute => ({
        key: `${row.appId}:${row.route}`,
        route: row.route,
        app: appOf(row.appId),
        errors: number(row.errors),
        requests: number(row.requests),
        rate: rate.format(row.requests > 0 ? row.errors / row.requests : 0),
        bad: row.requests > 0 && row.errors / row.requests >= BAD_ROUTE_SHARE,
        href: `${telemetryHref}&app=${encodeURIComponent(row.appId)}&route=${encodeURIComponent(row.route)}`,
      }),
    ),
  };
  // every registered app with its state and requests; health already reads them all, traffic is one grouped read
  const appRows: OverviewApp[] | null = health.value
    ? health.value.apps.map((app) => ({
        id: app.id,
        label: app.name,
        icon: iconOf(app.icon),
        color: app.accent,
        status: app.status === "ok" ? "ok" : app.online ? "warn" : "bad",
        requests: appTotals.value ? number(appTotals.value.get(app.id)?.requests ?? 0) : undefined,
      }))
    : null;

  return () => (
    <AdminLayout c={c} ui="v2" title={t.observability}>
      <OverviewScreen
        nav={observabilityAdminNav(c, locale, attention, "home")}
        state={state}
        readAt={clock.format(now)}
        hero={hero}
        figures={figures}
        // the hero already says how many server errors there are and leads to them
        signals={signals.filter((signal) => signal.id !== "server-errors")}
        quiet={verdict.tone === "ok" ? verdict.label : undefined}
        logs={logs}
        routes={routes}
        services={[
          { key: "postgres", label: "Postgres", icon: "database", color: "#336791", href: INFRA_HREF.postgres, status: infra.postgres },
          { key: "valkey", label: "Valkey", icon: "database", color: "#b91c1c", href: INFRA_HREF.valkey, status: infra.valkey },
          { key: "nats", label: "NATS", icon: "topology-star-3", color: "#0f766e", href: INFRA_HREF.nats, status: infra.nats },
        ]}
        apps={appRows}
      />
    </AdminLayout>
  );
});
