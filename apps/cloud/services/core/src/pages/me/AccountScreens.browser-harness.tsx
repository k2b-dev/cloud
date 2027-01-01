import { LocaleProvider } from "@k2b/ui";
import { Button, Pane } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import AccountWorkspace from "./AccountWorkspace";
import { phones, profileProps, quietSettings, securityProps, userView } from "./account-screens.fixture";
import ProfileScreen from "./ProfileScreen.island";
import { useProfileActions } from "./profile-actions";
import QuietTimeSection from "./QuietTimeSection";
import SecurityScreen from "./SecurityScreen.island";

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

render(
  () => (
    <LocaleProvider locale={document.documentElement.lang}>
      {screen === "security" || screen === "keys" ? (
        <SecurityScreen {...securityProps()} view={screen === "keys" ? "keys" : "security"} />
      ) : screen === "phones" ? (
        <SecurityScreen {...securityProps()} phones={phones} />
      ) : screen === "quiet" || screen === "quiet-timer" ? (
        <AccountWorkspace user={userView} place="notifications">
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
      ) : screen === "profile" ? (
        <ProfileScreen {...profileProps()} />
      ) : screen === "extend" ? (
        <ExtendAccount />
      ) : null}
    </LocaleProvider>
  ),
  host,
);
