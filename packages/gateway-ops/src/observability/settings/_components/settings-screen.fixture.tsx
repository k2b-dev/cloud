import { LocaleProvider } from "@k2b/ui";
import type { NavProps } from "@k2b/ui/v2";
import type { HealthApp, HealthWebhook } from "../../../frontend/health-webhook-queries";
import { LONG } from "../../_components/services-fixture-area";

/** The admin bar with Observability › Einstellungen as the current place. */
const settingsNav: NavProps = {
  title: "Administration",
  icon: "settings",
  groups: [
    {
      items: [
        { label: "Übersicht", icon: "layout-dashboard", href: "/admin" },
        { label: "Basiseinstellungen", icon: "adjustments", href: "/admin/settings" },
      ],
    },
    {
      label: "Betrieb",
      items: [
        { label: "Apps", icon: "apps", href: "/admin/apps" },
        { label: "Observability", icon: "activity", href: "/admin/observability" },
        { label: "Übersicht", icon: "dashboard", href: "/admin/observability", nested: true, dot: "warn" },
        { label: "Protokolle", icon: "file-text", href: "/admin/observability/logs", nested: true },
        { label: "Workflows", icon: "binary-tree", href: "/admin/observability/workflows", nested: true },
        { label: "Telemetrie", icon: "activity", href: "/admin/observability/telemetry", nested: true },
        { label: "Metriken", icon: "chart-bar", href: "/admin/observability/metrics", nested: true },
        { label: "Infrastruktur", icon: "server-2", href: "/admin/observability/infrastructure", nested: true, dot: "bad" },
        { label: "Einstellungen", icon: "settings", href: "/admin/observability/settings", nested: true, current: true },
        { label: "Personen", icon: "users", href: "/app/accounts" },
      ],
    },
  ],
};

import SettingsFormScreen from "./SettingsFormScreen.island";
import SettingsScreen from "./SettingsScreen.island";

export const BEREITSCHAFT = "hw_bereitschaft";

const webhook = (id: string, extra: Partial<HealthWebhook> = {}): HealthWebhook => ({
  id,
  name: "Bereitschaft",
  url: "https://alerts.internal/hooks/cloud",
  method: "POST",
  enabled: true,
  scopeKind: "all",
  scopeAppIds: [],
  sendOn: ["error", "recovery"],
  minStatus: "error",
  repeatIntervalMs: 1_800_000,
  timeoutMs: 5000,
  lastStatus: "ok",
  lastSentAt: "2026-11-25T09:12:00.000Z",
  lastError: null,
  ...extra,
});

const apps: HealthApp[] = [
  { id: "mail", name: "Mail", icon: "ti ti-mail", status: "ok", online: true, signals: [] },
  { id: "spaces", name: "Spaces", icon: "ti ti-layout", status: "warn", online: true, signals: ["stale"] },
];

/**
 * Settings from invented values. `area` picks the tab; for alerts `open` names the open alert ("new" for a new one) and
 * `state` "empty" or "loadfail" the list's other states; "unreadable" marks stored values as unreadable.
 */
export const SettingsScreenFixture = (props: {
  area?: "alerts" | "general";
  open?: string | null;
  state?: "normal" | "empty" | "loadfail" | "unreadable";
  worst?: boolean;
  locale?: string;
}) => {
  const locale = props.locale ?? "de";
  const area = props.area ?? "alerts";
  const unreadable = props.state === "unreadable";
  const webhooks =
    props.state === "loadfail"
      ? null
      : props.state === "empty"
        ? []
        : [
            webhook(BEREITSCHAFT),
            webhook("hw_status", {
              name: props.worst ? LONG : "Statusseite",
              method: "GET",
              lastStatus: "warn",
              lastError: "HTTP 502 von alerts.internal",
            }),
            webhook("hw_alt", { name: "Alter Kanal", enabled: false, lastStatus: null, lastSentAt: null }),
          ];
  return (
    <LocaleProvider locale={locale}>
      {area === "alerts" ? (
        <SettingsScreen
          nav={settingsNav}
          timeZone="Europe/Berlin"
          webhooks={webhooks}
          more={props.worst === true}
          openWebhook={null}
          apps={apps}
          open={props.open ?? null}
        />
      ) : (
        <SettingsFormScreen
          nav={settingsNav}
          values={{ schedule: "*/5 * * * *", targets: ["alerts.internal", "10.20.0.0/16"], logs: 14, events: 14, rollups: 90 }}
          unreadable={{ schedule: unreadable, events: unreadable }}
        />
      )}
    </LocaleProvider>
  );
};

export default () => <SettingsScreenFixture open={BEREITSCHAFT} />;
