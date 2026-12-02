import { LocaleProvider } from "@k2b/ui";
import type { NavProps } from "@k2b/ui/v2";
import { gatewayOpsMessages } from "../../messages";
import { BAD_ROUTE_SHARE, buildOverviewSignals, overviewQuery, overviewVerdict } from "../overview";
import type { FailingRoute, OverviewApp } from "./OverviewScreen";
import OverviewScreen from "./OverviewScreen.island";

// Invented operations for render and browser tests: fixed times, no production data.

export type OverviewFixtureData = "normal" | "quiet" | "worst";

/** The admin bar as `observabilityAdminNav` builds it, with the overview current. */
const nav: NavProps = {
  title: "Administration",
  icon: "settings",
  groups: [
    {
      items: [
        { label: "Apps", icon: "apps", href: "/admin/apps", count: 12 },
        { label: "Zugänge", icon: "users", href: "/admin/accounts" },
        { label: "Einstellungen", icon: "adjustments-horizontal", href: "/admin/settings" },
      ],
    },
    {
      label: "Betrieb",
      items: [
        { label: "Observability", icon: "activity-heartbeat", href: "/admin/observability" },
        { label: "Übersicht", icon: "layout-dashboard", href: "/admin/observability", nested: true, current: true, dot: "bad" },
        { label: "Logs", icon: "file-text", href: "/admin/observability/logs", nested: true },
        { label: "Läufe", icon: "player-play", href: "/admin/observability/runs", nested: true },
        { label: "Workflows", icon: "git-branch", href: "/admin/observability/workflows", nested: true },
        { label: "Capabilities", icon: "plug", href: "/admin/observability/capabilities", nested: true },
        { label: "Telemetrie", icon: "chart-line", href: "/admin/observability/telemetry", nested: true },
        { label: "Metriken", icon: "chart-dots", href: "/admin/observability/metrics", nested: true },
        { label: "Zustellungen", icon: "send", href: "/admin/observability/deliveries", nested: true },
        { label: "Gateway", icon: "route", href: "/admin/observability/gateway", nested: true },
        { label: "Infrastruktur", icon: "server-2", href: "/admin/observability/infrastructure", nested: true, dot: "warn" },
        { label: "Einstellungen", icon: "adjustments", href: "/admin/observability/settings", nested: true },
      ],
    },
  ],
};

const APPS: [id: string, label: string, icon: string, color: string, requests: number][] = [
  ["mail", "Mail", "mail", "#2563eb", 14_210],
  ["files", "Dateien", "folder", "#d97706", 9_822],
  ["pulse", "Pulse", "activity", "#db2777", 0],
  ["grids", "Grids", "table", "#16a34a", 6_104],
  ["notebooks", "Notizbücher", "notebook", "#7c3aed", 5_390],
  ["spaces", "Spaces", "layout-kanban", "#0891b2", 4_127],
  ["chat", "Chat", "message-circle", "#0d9488", 3_018],
  ["contacts", "Kontakte", "address-book", "#ea580c", 1_840],
  ["calendar", "Kalender", "calendar", "#c2410c", 1_206],
  ["assistant", "Assistent", "sparkles", "#9333ea", 1_094],
  ["tools", "Werkzeuge", "tool", "#475569", 612],
  ["core", "Cloud", "cloud", "#57534e", 767],
];
const app = (id: string) => {
  const found = APPS.find((entry) => entry[0] === id);
  return { label: found?.[1] ?? id, icon: found?.[2] ?? "apps", color: found?.[3] };
};

const ROUTES: FailingRoute[] = (
  [
    ["pulse", "/api/pulse/streams", 214, 214],
    ["chat", "/api/chat/rooms/:id/messages", 61, 2_840],
    ["files", "/api/files/upload/:id", 22, 1_904],
    ["mail", "/api/mail/send", 9, 6_120],
    ["grids", "/api/grids/bases/:id/rows", 6, 3_311],
  ] as const
).map(([id, route, errors, requests]) => ({
  key: `${id}:${route}`,
  route,
  app: app(id),
  errors: errors.toLocaleString("de"),
  requests: requests.toLocaleString("de"),
  rate: new Intl.NumberFormat("de", { style: "percent", maximumFractionDigits: 1 }).format(errors / requests),
  bad: errors / requests >= BAD_ROUTE_SHARE,
  href: `/admin/observability/telemetry?range=24h&app=${id}&route=${encodeURIComponent(route)}`,
}));

const WORST_ROUTE: FailingRoute = {
  key: "werkstatt:long",
  route: "/api/werkstatt/kunden/:kundeId/auftraege/:auftragId/positionen/:positionId/anhaenge/:anhangId/vorschau",
  app: { label: "Kunden & Aufträge (Werkstatt Nord)", icon: "tool" },
  errors: "123.456",
  requests: "123.456",
  rate: "100 %",
  bad: true,
  href: "/admin/observability/telemetry?range=24h&app=werkstatt",
};

/** Server errors per hour of the window: a quiet base with the burst of the incident. */
const ERRORS = [4, 6, 3, 5, 8, 6, 4, 3, 2, 3, 5, 9, 12, 48, 61, 22, 9, 7, 10, 14, 18, 25, 16, 11];
/** Log warnings and errors per hour. */
const WARNINGS = [3, 2, 2, 1, 1, 2, 4, 6, 9, 7, 5, 4, 6, 11, 14, 9, 6, 5, 4, 3, 4, 6, 5, 3];
const LOG_ERRORS = [0, 1, 0, 0, 0, 0, 1, 1, 2, 1, 1, 2, 3, 9, 12, 5, 2, 1, 2, 2, 3, 4, 3, 2];
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** The overview for one window and data set, as the page renders it. */
export const OverviewScreenFixture = (props: { search: string; locale?: string; data?: OverviewFixtureData }) => {
  const locale = props.locale ?? "de";
  const { t } = gatewayOpsMessages.resolve([locale]);
  const data = props.data ?? "normal";
  const query = overviewQuery(locale);
  const { state } = query.parse(new URLSearchParams(props.search));
  const range = state.filters.range.kind === "preset" ? state.filters.range.preset : "24h";
  const quiet = data === "quiet";
  const worst = data === "worst";
  const signals = buildOverviewSignals(
    {
      range,
      jobsWindow: range === "6h" ? "12h" : range,
      offlineApps: quiet
        ? []
        : worst
          ? ["Kunden & Aufträge (Werkstatt Nord) – Auftragsverwaltung", "Mail", "Dateien", "Notizbücher", "Kalender", "Календарь"]
          : ["Pulse"],
      serverErrors: quiet ? 0 : worst ? 1_234_567 : 311,
      rateLimited: worst ? 12 : 0,
      failedRuns: quiet ? 0 : worst ? 98_765 : 14,
      stuckRuns: quiet ? 0 : 1,
      logErrors: quiet ? 0 : 23,
      unavailable: worst ? { logs: "connect ECONNREFUSED 10.0.0.12:5432 — the log store did not answer within 5 s" } : {},
      // whom the signals are about, as the page words them from its reads
      who: quiet
        ? {}
        : worst
          ? { "failed-runs": "Postfach importieren 4.211, Backup Datenbank 1.002 +17" }
          : {
              "offline-apps": "Pulse seit 10:40",
              "failed-runs": "Postfach importieren 9, Backup Datenbank 3 +2",
              "stuck-runs": "Suchindex seit 40 Min.",
            },
    },
    locale,
  );
  const verdict = overviewVerdict(signals, locale);
  const errors = quiet ? ERRORS.map(() => 0) : worst ? ERRORS.map((value) => value * 4_000) : ERRORS;
  const apps: OverviewApp[] = [
    ...(worst
      ? [
          {
            id: "kunden-und-auftraege-werkstatt-nord",
            label: "Kunden & Aufträge (Werkstatt Nord) – Auftragsverwaltung",
            icon: "tool",
            status: "bad" as const,
            requests: "0",
          },
        ]
      : []),
    ...APPS.map(([id, label, icon, color, requests]) => ({
      id,
      label,
      icon,
      color,
      requests: (worst ? requests * 98_765 : requests).toLocaleString("de"),
      status: quiet ? ("ok" as const) : id === "pulse" ? ("bad" as const) : id === "chat" ? ("warn" as const) : ("ok" as const),
    })),
  ];
  return (
    <LocaleProvider locale={locale}>
      <OverviewScreen
        nav={nav}
        state={state}
        readAt="14:32"
        hero={{
          value: quiet ? "0" : worst ? "1.234.567" : "311",
          label: t.serverErrorsIn({ window: t.windowShort({ range }) }),
          meta: quiet ? "0 % von 45.530 Anfragen" : worst ? "10 % von 12.345.678.901 Anfragen" : "0,68 % von 45.530 Anfragen",
          href: "/admin/observability/telemetry?range=24h&only=errors",
          bars: errors,
          barsLabel: "Serverfehler je Stunde",
          caption: ["gestern 15:00", t.serverErrorsPer({ per: t.perInterval({ minutes: 60 }) }), t.now],
        }}
        figures={[
          { label: t.appsOnline, value: quiet ? "12" : "11", note: t.ofTotal({ total: "12" }) },
          { label: t.runs, value: worst ? "12.345.678" : "3.482", note: "p95 4,2 s" },
          { label: t.logEntries, value: worst ? "98.765.432" : "9.120", note: t.windowShort({ range: "24h" }), wide: true },
        ]}
        signals={signals.filter((signal) => signal.id !== "server-errors")}
        quiet={verdict.tone === "ok" ? verdict.label : undefined}
        logs={{
          warnings: quiet ? WARNINGS.map(() => 0) : WARNINGS,
          errors: quiet ? LOG_ERRORS.map(() => 0) : LOG_ERRORS,
          totals: { warnings: sum(WARNINGS).toLocaleString("de"), errors: sum(LOG_ERRORS).toLocaleString("de") },
          per: t.perInterval({ minutes: 60 }),
          href: "/admin/observability/logs?time=last-24h",
          error: worst ? "Der Protokollspeicher war nicht lesbar." : null,
        }}
        routes={{
          rows: quiet ? [] : worst ? [WORST_ROUTE, ...ROUTES] : ROUTES,
          error: null,
          href: "/admin/observability/telemetry?range=24h&only=errors",
        }}
        services={[
          {
            key: "postgres",
            label: "Postgres",
            icon: "database",
            color: "#336791",
            href: "/admin/observability/infrastructure/postgres",
            status: worst ? "warn" : "ok",
          },
          {
            key: "valkey",
            label: "Valkey",
            icon: "database",
            color: "#b91c1c",
            href: "/admin/observability/infrastructure/valkey",
            status: worst ? "bad" : "ok",
          },
          {
            key: "nats",
            label: "NATS",
            icon: "topology-star-3",
            color: "#0f766e",
            href: "/admin/observability/infrastructure/nats",
            status: quiet ? "ok" : worst ? undefined : "warn",
          },
        ]}
        apps={apps}
      />
    </LocaleProvider>
  );
};
