import { LocaleProvider } from "@k2b/ui";
import type { NavProps } from "@k2b/ui/v2";
import CapabilitiesScreen, { type ExecutionRow } from "../capabilities/_components/CapabilitiesScreen";
import { executionDetail } from "../capabilities/detail";
import { capabilitiesQuery, parseCapabilitiesAddress } from "../capabilities/query";
import RoutesScreen, { type RouteRow } from "../gateway/_components/RoutesScreen";
import { routesQuery } from "../gateway/query";
import NotificationsScreen, { type DefinitionRow, type LegacyRow } from "../notifications/_components/NotificationsScreen";
import { legacyQuery, registryQuery } from "../notifications/query";

// Invented operations for the browser test of the gateway routes, notifications and capabilities screens: fixed times,
// no production data. `worst` carries the longest names, the biggest numbers and the empty cases each column meets.

export type PagesFixtureScreen = "routes" | "registry" | "legacy" | "capabilities";
export type PagesFixtureData = "normal" | "worst";

const nav: NavProps = {
  title: "Administration",
  icon: "settings",
  groups: [{ items: [{ label: "Betrieb", icon: "dashboard", href: "/admin/observability", current: true }] }],
};
/** The admin bar as `observabilityAdminNav` builds it for the gateway routes. */
const routesNav: NavProps = {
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
        { label: "Übersicht", icon: "layout-dashboard", href: "/admin/observability", nested: true },
        { label: "Logs", icon: "file-text", href: "/admin/observability/logs", nested: true },
        { label: "Läufe", icon: "player-play", href: "/admin/observability/runs", nested: true },
        { label: "Telemetrie", icon: "chart-line", href: "/admin/observability/telemetry", nested: true },
        { label: "Metriken", icon: "chart-dots", href: "/admin/observability/metrics", nested: true },
        { label: "Zustellungen", icon: "send", href: "/admin/observability/deliveries", nested: true },
        { label: "Gateway", icon: "route", href: "/admin/observability/gateway", nested: true, current: true },
        { label: "Infrastruktur", icon: "server-2", href: "/admin/observability/infrastructure", nested: true, dot: "warn" },
        { label: "Einstellungen", icon: "adjustments", href: "/admin/observability/settings", nested: true },
      ],
    },
  ],
};
const APPS = [
  { id: "mail", label: "Mail", icon: "mail", color: "#2563eb" },
  { id: "files", label: "Dateien", icon: "folder", color: "#d97706" },
  { id: "notebooks", label: "Notizbücher", icon: "notebook", color: "#7c3aed" },
  { id: "werkstatt", label: "Kunden & Aufträge (Werkstatt Nord)", icon: "tool", color: "#475569" },
];
const LONG = "/api/werkstatt/kunden/:kundeId/auftraege/:auftragId/positionen/:positionId/anhaenge/:anhangId/vorschau";

/** The apps behind the router's prefixes, as a Cloud with its built-in apps registers them. */
const ROUTE_APPS = [
  { id: "mail", label: "Mail", icon: "mail", color: "#2563eb" },
  { id: "files", label: "Dateien", icon: "folder", color: "#d97706" },
  { id: "grids", label: "Grids", icon: "table", color: "#16a34a" },
  { id: "notebooks", label: "Notizbücher", icon: "notebook", color: "#7c3aed" },
  { id: "spaces", label: "Spaces", icon: "layout-kanban", color: "#0891b2" },
  { id: "chat", label: "Chat", icon: "message-circle", color: "#0d9488" },
  { id: "contacts", label: "Kontakte", icon: "address-book", color: "#ea580c" },
  { id: "venue", label: "Venue", icon: "coffee", color: "#c2410c" },
  { id: "assistant", label: "Assistent", icon: "sparkles", color: "#9333ea" },
  { id: "core", label: "Cloud", icon: "cloud", color: "#57534e" },
  { id: "tools", label: "Werkzeuge", icon: "tool", color: "#475569" },
  { id: "pulse", label: "Pulse", icon: "activity", color: "#db2777" },
];
/** One prefix per app with the window's traffic, most requests first (invented, shaped like the mockup's table). */
const ROUTES: [prefix: string, app: string, requests: number, errors: number][] = [
  ["/mail", "mail", 14_210, 9],
  ["/api/files", "files", 9_822, 22],
  ["/grids", "grids", 6_104, 6],
  ["/notebooks", "notebooks", 5_390, 0],
  ["/spaces", "spaces", 4_127, 0],
  ["/api/chat", "chat", 3_018, 61],
  ["/contacts", "contacts", 1_840, 0],
  ["/venue", "venue", 1_206, 0],
  ["/assistant", "assistant", 1_094, 0],
  ["/core", "core", 767, 0],
  ["/tools", "tools", 612, 0],
  ["/api/pulse", "pulse", 214, 214],
];
/** Every app the routes fixture names, so each of them is a filter option. */
const ROUTE_FILTER_APPS = [...ROUTE_APPS, ...APPS.filter((app) => !ROUTE_APPS.some((known) => known.id === app.id))];
const routeApp = (id: string) => ROUTE_APPS.find((app) => app.id === id) ?? ROUTE_APPS[0]!;

const routes = (worst: boolean): RouteRow[] => [
  ...(worst ? [{ prefix: LONG, app: { ...APPS[3]! }, requests: "12.345.678.901", errors: "123.456", failing: true }] : []),
  ...ROUTES.map(([prefix, app, requests, errors]) => ({
    prefix,
    app: { ...routeApp(app) },
    requests: requests.toLocaleString("de"),
    errors: errors.toLocaleString("de"),
    failing: errors > 0,
  })),
];

const definitions = (worst: boolean, many = false): DefinitionRow[] =>
  Array.from({ length: many ? 100 : worst ? 3 : 12 }, (_, index) => ({
    id: `def-${index}`,
    label:
      worst && index === 0
        ? "Erinnerung an überfällige Rechnungen mit Mahnstufe und Zahlungsziel für Rahmenverträge"
        : `Benachrichtigung ${index + 1}`,
    description: index % 2 ? "Ungelesene Nachrichten des Tages" : "",
    kind: `mail.kind-${index}`,
    app: { ...APPS[index % 4]! },
    recipientKind: "user",
    recommended: index % 3 ? ["email", "browser"] : [],
    required: index % 4 === 0 ? ["email"] : [],
    events: worst ? "1.234.567" : String(index * 17),
    failures: index === 2 ? 3 : 0,
    lastSeen: index === 5 ? "—" : "24.11., 09:44",
    active: index !== 7,
  }));

const earlier = (worst: boolean, many = false): LegacyRow[] =>
  Array.from({ length: many ? 100 : worst ? 3 : 14 }, (_, index) => ({
    id: `n-${index}`,
    status: index % 5 === 0 ? "error" : index % 3 === 0 ? "pending" : "sent",
    recipient:
      worst && index === 0
        ? "sehr.lange.adresse.fuer.die.buchhaltung.werkstatt-nord@kunden-und-auftraege.example.test"
        : `person${index}@example.test`,
    subject:
      worst && index === 1
        ? "Ihre Zugangsdaten für das Kundenportal der Werkstatt Nord – bitte innerhalb von 48 Stunden bestätigen"
        : `Willkommen ${index}`,
    sentBy: index % 2 ? "Ada Admin" : null,
    created: "24.11., 09:44",
    error: index % 5 === 0 ? "SMTP 550 mailbox unavailable" : null,
  }));

const executions = (worst: boolean, many: boolean): ExecutionRow[] =>
  Array.from({ length: many ? 50 : worst ? 3 : 20 }, (_, index) => ({
    id: `e-${index}`,
    requestId: `request-${many && index === 1 ? 0 : index}`,
    app: { ...APPS[index % 4]! },
    capability:
      worst && index === 0
        ? "werkstatt.auftraege.positionen.anhaenge.vorschau-erzeugen-und-versenden"
        : `mail.${["send", "search", "label"][index % 3]}`,
    origin: { label: ["Assistent", "MCP", "HTTP"][index % 3]!, icon: ["sparkles", "plug-connected", "world"][index % 3]! },
    status: index % 6 === 0 ? "failed" : index % 7 === 0 ? "denied" : "succeeded",
    statusLabel: index % 6 === 0 ? "Fehlgeschlagen" : index % 7 === 0 ? "Abgelehnt" : "Erfolgreich",
    destructive: index % 9 === 0,
    kind: index % 2 ? "Aktion" : "Abfrage",
    duration: index % 6 === 0 ? "6,2 Sek." : "120 ms",
    slow: index % 6 === 0,
    started: "26.11., 09:00:00",
    user: index % 4 ? { id: `u-${index}`, label: worst ? "Maximiliane Sophie von Hohenberg-Schwarzenfels" : "Ada Admin" } : null,
  }));

const cells = (worst: boolean) => [
  { icon: "plug", label: "Aufrufe", value: worst ? "12.345.678" : "1.284", meta: "Ø 820 ms" },
  { icon: "alert-circle", label: "Fehlgeschlagen", value: "7", meta: "inkl. Zeitlimits", tone: "bad" as const },
  { icon: "ban", label: "Abgelehnt", value: "2", meta: "Destruktiv: 1", tone: "warn" as const },
  { icon: "hourglass", label: "95. Perzentil", value: "6,4 Sek.", meta: "Im gewählten Zeitraum", tone: "warn" as const },
];

/** One of the three screens for an address and data set, as its page renders it. */
export const PagesFixture = (props: { screen: PagesFixtureScreen; search: string; data: PagesFixtureData }) => {
  const worst = props.data === "worst";
  const params = new URLSearchParams(props.search);
  const screen = () => {
    if (props.screen === "routes") {
      const query = routesQuery("de", ROUTE_FILTER_APPS);
      const prefixes = routes(worst);
      if (params.has("many"))
        for (let i = 1; i <= 1000; i++)
          prefixes.push({ prefix: `/api/mail/${i}`, app: routeApp("mail"), requests: "1", errors: "0", failing: false });
      return (
        <RoutesScreen
          nav={routesNav}
          apps={ROUTE_FILTER_APPS.map((app) => ({ id: app.id, label: app.label }))}
          state={query.parse(params).state}
          hero={{
            value: worst ? "12.345.678.901" : "45.530",
            label: "Anfragen in 24 Std",
            meta: "214 ohne passende Route · 0,4 %",
            // requests per hour of the window, with the errors among them (invented)
            bars: [
              820, 610, 480, 410, 390, 520, 940, 1620, 2610, 3180, 3320, 3010, 2840, 2990, 3240, 3110, 2980, 2710, 2390, 2080, 1690, 1410,
              1180, 1000,
            ].map((requests, index) => ({
              requests: worst ? requests * 1000 : requests,
              errors: [13, 14, 21].includes(index) ? 214 : index % 5 === 0 ? 9 : 0,
            })),
            barsLabel: "Anfragen je Abschnitt des Zeitraums: 45.530 insgesamt, höchstens 3.320 in einem Abschnitt",
            caption: ["15:00", "jetzt"],
          }}
          figures={[
            { label: "Präfixe", value: String(prefixes.length), note: "Tabelle v412" },
            { label: "Router", value: "6 Tg.", note: "seit 09:12" },
          ]}
          warnings={worst ? [`${LONG} · werkstatt: shadowed (a longer prefix of another app answers first)`] : []}
          rows={prefixes}
          total={prefixes.length}
          trafficError={null}
          byApp={
            worst
              ? APPS.map((app, index) => ({ ...app, requests: 12_345_678_901 / (index + 1) }))
              : ROUTES.slice(0, 12).map(([, app, requests]) => ({ ...routeApp(app), requests }))
          }
        />
      );
    }
    if (props.screen === "capabilities") {
      const address = parseCapabilitiesAddress(
        capabilitiesQuery("de", { apps: APPS.map((app) => app.id), capabilities: ["mail.send"] }),
        params,
      );
      return (
        <CapabilitiesScreen
          nav={nav}
          state={address.state}
          tab={address.tab}
          scope={{ apps: APPS.map((app) => app.id), capabilities: ["mail.send"] }}
          lead={worst ? "12.345.678 Aufrufe" : "1.284 Aufrufe"}
          ignored={null}
          failure={null}
          cells={cells(worst)}
          rows={executions(worst, params.has("many"))}
          groups={{
            apps: APPS.map((app, index) => ({ ...app, executions: String(1_000 - index * 100), failed: index, denied: 0, destructive: 0 })),
            capabilities: [{ id: "mail.send", label: "mail.send", icon: "plug", executions: "900", failed: 7, denied: 2, destructive: 1 }],
          }}
          cursor={address.cursor}
          nextCursor={params.has("many") ? "cursor-2" : null}
          request={address.request}
          execution={address.execution}
          detail={
            address.request
              ? executionDetail(
                  [
                    {
                      id: "e-0",
                      requestId: address.request,
                      origin: "assistant",
                      appId: "mail",
                      capability: "mail.send",
                      kind: "action",
                      destructive: true,
                      actorKind: "user",
                      actorId: "11111111-1111-4111-8111-111111111111",
                      userId: "11111111-1111-4111-8111-111111111111",
                      accessSubjectType: "user",
                      accessSubjectId: "11111111-1111-4111-8111-111111111111",
                      status: "failed",
                      errorCode: "smtp_refused",
                      inputMeta: { type: "object", keys: ["to", "subject", "body"], omittedKeys: 2 },
                      outputMeta: null,
                      idempotencyKey: "send-7f3a9c",
                      replayed: false,
                      startedAt: "2026-11-26T09:00:00.000Z",
                      completedAt: "2026-11-26T09:00:06.000Z",
                      durationMs: 6_200,
                    },
                  ],
                  "de",
                )
              : null
          }
          user={null}
        />
      );
    }
    const page = Number(params.get("page") ?? 1);
    const many = params.has("many");
    return (
      <NotificationsScreen
        nav={nav}
        view={props.screen === "legacy" ? "legacy" : "registry"}
        open={params.get("notification")}
        opened={(() => {
          const row = earlier(worst).find((candidate) => candidate.id === params.get("notification"));
          return row ? { ...row, content: "<p>Hallo</p>" } : null;
        })()}
        apps={APPS.map((app) => ({ id: app.id, label: app.label }))}
        page={page}
        registry={
          props.screen === "registry"
            ? {
                state: registryQuery("de", APPS).parse(params).state,
                rows: definitions(worst, many),
                total: many ? 101 : worst ? 3 : 12,
                cells: cells(worst).map((cell, index) => ({ ...cell, label: ["Definitionen", "Aktiv", "Apps", "Pflicht"][index]! })),
              }
            : null
        }
        legacy={
          props.screen === "legacy"
            ? {
                state: legacyQuery("de").parse(params).state,
                rows: earlier(worst, many),
                total: many ? 101 : worst ? 3 : 14,
                cells: cells(worst).slice(0, 3),
                pendingSystem: worst ? 1_234 : 2,
                searchFacts: params.get("q") ? ["12.345 Treffer", "1.234 Fehler", "56 ausstehend"] : [],
              }
            : null
        }
      />
    );
  };
  return <LocaleProvider locale="de">{screen()}</LocaleProvider>;
};
