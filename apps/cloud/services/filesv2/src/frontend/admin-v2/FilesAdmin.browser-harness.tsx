import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import { parseAdminLocation } from "../admin-location";
import FilesAdmin from "./FilesAdmin.island";
import * as fixtures from "./files-admin.fixture";

// The Files administration in the browser with its islands running: `?state=` names a fixture of the mockup's states.
const states = {
  ...fixtures.storageStates,
  ...fixtures.shareStates,
  ...fixtures.templateStates,
  ...fixtures.settingsStates,
  ...fixtures.activityStates,
  ...fixtures.machineStates,
};
const state = new URL(location.href).searchParams.get("state") ?? "ablagen";
const locale = new URL(location.href).searchParams.get("lang") ?? "de";
const fixture =
  state === "aktivitaet-grenzen" || state === "aktivitaet-lang" ? "aktivitaet" : state === "maschinen-liste" ? "maschinen" : state;
const data = (states[fixture.replace(/-seiten$/, "") as keyof typeof states] ?? fixtures.storageStates.ablagen!)();
if (state.endsWith("-seiten") && data.view === "storages") {
  const rows = fixtures.storageRange(1, 50);
  const next = fixtures.adminRowId(50);
  if (data.browse) data.browse = { ...data.browse, items: rows.entries, next };
  else if (data.machines) {
    data.location.open = undefined;
    data.machines = { storages: { items: rows.machines, next } };
  } else if (data.archives) {
    data.location.q = "Team";
    data.archives = { items: rows.archives, next };
  } else {
    data.location.q = "Team";
    data.location.status = "existing";
    data.result = { ...data.result, items: new URL(location.href).searchParams.has("empty") ? [] : rows.directories, next };
  }
}
if (state === "vorlagen-seiten" && data.view === "templates") {
  data.location.q = "Angebot";
  data.templates = { items: fixtures.templateRange(1, 50), next: fixtures.adminRowId(50) };
}
if (state.endsWith("-seiten") && data.view === "shares") {
  if (new URL(location.href).searchParams.has("after")) data.location.after = fixtures.adminRowId(0);
  if (data.location.tab === "uploads") data.uploads = { items: fixtures.uploadRange(1, 50), next: fixtures.adminRowId(50) };
  else data.shares = { items: fixtures.shareRange(1, 50), next: fixtures.adminRowId(50) };
}
const selected = new URL(location.href).searchParams.get("open");
if ((state === "backend-collision" || selected?.startsWith("ada.renz/")) && data.view === "storages") {
  data.location = parseAdminLocation(location.href);
  const home = fixtures.people[0]!;
  data.result = fixtures.result([
    { ...home, backend: "s3" },
    {
      ...home,
      status: "conflict",
      reason: "binding_conflict",
      actions: { archive: false, browse: false, delete: false, retire: false, adopt: false, create: false },
    },
  ]);
}
if (state === "maschinen-liste" && data.view === "storages") data.location = { ...data.location, open: undefined };
if (state === "aktivitaet-grenzen" && data.view === "activity" && data.initial) {
  data.initial.page = { ...data.initial.page, searchLimitReached: true };
}
if (state === "aktivitaet-lang" && data.view === "activity" && data.initial) {
  const items = fixtures.activityRange(0, 100);
  data.initial.page = { ...data.initial.page, items, visibleCount: items.length, next: "older", exhausted: false };
}
render(
  () => (
    <LocaleProvider locale={locale}>
      <FilesAdmin
        nav={{
          title: "Administration",
          icon: "settings",
          groups: [{ label: "Einstellungen je App", items: [{ label: "Dateien", icon: "folder", href: "/admin/filesv2", current: true }] }],
        }}
        clock={{ now: fixtures.fixtureNow, dateConfig: { locale, timeZone: "Europe/Berlin" } }}
        data={data}
      />
    </LocaleProvider>
  ),
  document.getElementById("app")!,
);
