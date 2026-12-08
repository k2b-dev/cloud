import { LocaleProvider } from "@k2b/ui";
import type { NavProps } from "@k2b/ui/v2";
import { parseRunsAddress, runsQuery } from "../query";
import RunsScreen from "./RunsScreen.island";
import { FIXTURE_APPS, type FixtureData, fixtureJobRecord, fixtureList, fixtureMinutes, fixtureSchedules } from "./runs-fixture-data";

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
        { label: "Übersicht", icon: "layout-dashboard", href: "/admin/observability", nested: true },
        { label: "Logs", icon: "file-text", href: "/admin/observability/logs", nested: true },
        { label: "Läufe", icon: "player-play", href: "/admin/observability/runs", nested: true, current: true },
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

/** The screen for one address, as the page renders it. */
export const RunsScreenFixture = (props: { search: string; locale?: string; data?: FixtureData }) => {
  const query = runsQuery(props.locale ?? "de", FIXTURE_APPS);
  const address = parseRunsAddress(query, new URLSearchParams(props.search));
  return (
    <LocaleProvider locale={props.locale ?? "de"}>
      <RunsScreen
        nav={nav}
        apps={FIXTURE_APPS}
        timeZone="Europe/Berlin"
        now="2026-11-24T09:44:10.000Z"
        state={address.state}
        page={address.page}
        run={address.run}
        tab={address.tab}
        ignored={address.issues.length ? address.issues.map((issue) => `${issue.param}=${issue.value}`).join(", ") : null}
        list={address.tab === "runs" ? fixtureList(props.search, address.page, props.data) : null}
        minutes={
          address.tab === "minutes"
            ? props.data === "storefailed"
              ? { minutes: null, error: "unavailable" }
              : { minutes: fixtureMinutes(address.page, props.data), error: null }
            : null
        }
        record={address.run ? { record: address.run.kind === "job" ? fixtureJobRecord : null, error: null } : null}
        names={
          address.state.filters.workflow
            ? { workflow: [{ value: address.state.filters.workflow, label: "Neue Anfrage zuordnen", meta: "mail" }] }
            : undefined
        }
        schedules={address.tab === "schedules" ? { schedules: fixtureSchedules, warnings: [], error: null } : null}
      />
    </LocaleProvider>
  );
};
