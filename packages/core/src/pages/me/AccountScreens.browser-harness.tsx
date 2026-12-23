import { LocaleProvider } from "@k2b/ui";
import { Pane } from "@k2b/ui/v2";
import { render } from "solid-js/web";
import AccountWorkspace from "./AccountWorkspace";
import { phones, quietSettings, securityProps, userView } from "./account-screens.fixture";
import QuietTimeSection from "./QuietTimeSection";
import SecurityScreen from "./SecurityScreen.island";

/** Account screens for a browser test: `<html data-screen>` names the screen; the test answers the API. */
const host = document.getElementById("root");
if (!host) throw new Error("Missing harness root");
const screen = document.documentElement.dataset.screen;
render(
  () => (
    <LocaleProvider locale="en">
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
      ) : null}
    </LocaleProvider>
  ),
  host,
);
