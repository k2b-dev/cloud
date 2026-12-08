import { LocaleProvider } from "@k2b/ui";
import { render } from "solid-js/web";
import WeatherAdmin from "./WeatherAdmin.island";
import WeatherScreen from "./WeatherScreen";
import { weatherScreenFixtures } from "./weather-screen.fixture";

// `?settings` shows the administrator's settings screen inside the admin bar (`?unreadable` with a stored value this
// app cannot read); otherwise the v2 overview without saved locations (or the fixture `?screen=` names), whose
// "Ort hinzufügen" opens the city search.
const params = new URL(location.href).searchParams;
const settings = params.has("settings");
const screen = weatherScreenFixtures[params.get("screen") ?? "empty"] ?? weatherScreenFixtures.empty!;
render(
  () => (
    <LocaleProvider locale="de">
      {settings ? (
        <WeatherAdmin
          nav={{
            title: "Administration",
            icon: "settings",
            groups: [
              {
                label: "Apps",
                items: [
                  { label: "Mail", icon: "mail", href: "/admin/mail" },
                  { label: "Wetter", icon: "cloud", href: "/admin/weather", current: true },
                ],
              },
            ],
          }}
          initial={{ "weather.default_lat": "48.4", "weather.default_lon": "10", "weather.cache_minutes": "30" }}
          unreadable={{ "weather.default_lon": params.has("unreadable") }}
        />
      ) : (
        <WeatherScreen {...screen} />
      )}
    </LocaleProvider>
  ),
  // the Cloud shell's `#root` when the test draws the shell around the screen, else the bare page's `#app`
  (document.getElementById("root") ?? document.getElementById("app"))!,
);
