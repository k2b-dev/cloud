import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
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
const fixture = state === "aktivitaet-grenzen" ? "aktivitaet" : state === "maschinen-liste" ? "maschinen" : state;
const data = (states[fixture as keyof typeof states] ?? fixtures.storageStates.ablagen!)();
if (state === "maschinen-liste" && data.view === "storages") data.location = { ...data.location, open: undefined };
if (state === "aktivitaet-grenzen" && data.view === "activity" && data.initial) {
  data.initial.page = { ...data.initial.page, next: "older", exhausted: false, searchLimitReached: true };
}
render(
  () => (
    <LocaleProvider locale="de">
      <FilesAdmin
        nav={{
          title: "Administration",
          icon: "settings",
          groups: [{ label: "Einstellungen je App", items: [{ label: "Dateien", icon: "folder", href: "/admin/filesv2", current: true }] }],
        }}
        clock={{ now: fixtures.fixtureNow, dateConfig: { locale: "de", timeZone: "Europe/Berlin" } }}
        data={data}
      />
    </LocaleProvider>
  ),
  document.getElementById("app")!,
);
