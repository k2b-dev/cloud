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
};
const state = new URL(location.href).searchParams.get("state") ?? "ablagen";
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
        data={(states[state as keyof typeof states] ?? fixtures.storageStates.ablagen!)()}
      />
    </LocaleProvider>
  ),
  document.getElementById("app")!,
);
