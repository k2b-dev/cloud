import { registerGlobalSearchHost } from "@k2b/cloud/browser/testing";
import { watchAppBadges } from "@k2b/cloud/ssr/app-badges";
import GlobalSearchTrigger from "@k2b/cloud/ssr/GlobalSearchTrigger";
import { createGlobalSearchHost } from "@k2b/cloud/ssr/global-search-host";
import { LocaleProvider } from "@k2b/ui";
import { Button, Pane } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import AccountWorkspace from "./AccountWorkspace";
import { phones, profileProps, quietSettings, securityProps } from "./account-screens.fixture";
import ProfileScreen from "./ProfileScreen.island";
import { useProfileActions } from "./profile-actions";
import QuietTimeSection from "./QuietTimeSection";
import SecurityScreen from "./SecurityScreen.island";
import ServiceAccountsScreen from "./ServiceAccountsScreen.island";

/** Account screens for a browser test: `<html data-screen>` names the screen; the test answers the API. */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const screen = document.documentElement.dataset.screen;

/** The deed of the profile that extends one's own account, for a guest whose account ends soon. */
const ExtendAccount = () => {
  const actions = useProfileActions({
    user: { provider: "local", uid: "petra", givenname: "Petra", sn: "Lindqvist", displayName: "Petra Lindqvist", ipa: null },
    appName: "Cloud",
    freeIpaEnabled: false,
    extension: { expires: "2026-12-03T23:59:59.000Z", days: 365 },
  });
  return (
    <>
      <Button onClick={() => actions.extend?.()}>Extend</Button>
      {actions.dialogs()}
    </>
  );
};

/** The deed of the profile that changes contact details and SSH keys. */
const EditDetails = () => {
  const actions = useProfileActions({
    user: {
      provider: "ipa",
      uid: "petra",
      givenname: "Petra",
      sn: "Lindqvist",
      displayName: "Petra Lindqvist",
      ipa: {
        phone: null,
        address: { street: null, postalCode: null, city: null, state: null },
        sshPublicKeys: ["ssh-ed25519 AAAAexample laptop"],
      },
    },
    appName: "Cloud",
    freeIpaEnabled: true,
  });
  return (
    <>
      <Button onClick={() => actions.editDetails?.()}>Edit</Button>
      {actions.dialogs()}
    </>
  );
};
if (screen === "phone-search") {
  // the shell names the person, so its bar holds the search button
  const shell = document.body.appendChild(document.createElement("script"));
  shell.id = "cloud-shell-data";
  shell.type = "application/json";
  shell.textContent = JSON.stringify({ apps: [], legalLinks: [], searchLinks: {}, profile: { userId: "u1", name: "Anna" } });
}
// `?badges`: the reads of the page shell's rail, which hold the number of open approvals.
if (new URLSearchParams(location.search).has("badges")) watchAppBadges([]);
// The search of the page shell, which "Find a setting" opens.
const search = createGlobalSearchHost(() => []);
registerGlobalSearchHost(search.open, search.dispose);

render(
  () => (
    <LocaleProvider locale={document.documentElement.lang}>
      {screen === "phone-search" ? (
        <>
          <header style={{ position: "fixed", top: "0", right: "0", "z-index": "5" }}>
            <GlobalSearchTrigger variant="header" page />
          </header>
          <SecurityScreen {...securityProps()} />
        </>
      ) : screen === "security" ? (
        <SecurityScreen {...securityProps()} />
      ) : screen === "phones" ? (
        <SecurityScreen {...securityProps()} phones={phones} />
      ) : screen === "quiet" || screen === "quiet-timer" ? (
        <AccountWorkspace place="notifications">
          <Pane label="Do not disturb">
            <QuietTimeSection
              initial={
                screen === "quiet-timer"
                  ? { ...quietSettings, state: { ...quietSettings.state, nextStart: "2026-11-24T11:00:00.000Z" } }
                  : quietSettings
              }
              dateConfig={{ timeZone: "Europe/Berlin", locale: "en", firstDayOfWeek: 1 }}
            />
          </Pane>
        </AccountWorkspace>
      ) : screen === "service-accounts" ? (
        <ServiceAccountsScreen
          person={{ id: "u1", name: "Petra Lindqvist", avatarHash: null }}
          initial={{ items: [], pagination: { page: 1, per_page: 50, total: 0, total_pages: 0, has_next: false } }}
          now="2026-11-24T10:00:00.000Z"
          timeZone="Europe/Berlin"
          mayCreate
        />
      ) : screen === "profile" ? (
        <ProfileScreen {...profileProps()} />
      ) : screen === "extend" ? (
        <ExtendAccount />
      ) : screen === "details" ? (
        <EditDetails />
      ) : null}
    </LocaleProvider>
  ),
  host,
);
