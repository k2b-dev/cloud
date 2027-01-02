import { type AuthContext, auth, getLocale } from "@k2b/cloud/server";
import { weatherService } from "@k2b/cloud/services";
import { Layout } from "@k2b/cloud/ssr";
import { ssr } from "../../config";
import { weatherMessages } from "../../messages";
import { placeForecasts } from "../place-forecasts";
import WeatherScreen from "../WeatherScreen.island";
import { weatherFormat } from "../weather-view";

/** One saved location on v2; the sidebar shows every saved location with its current symbol and temperature. */
export default ssr<AuthContext>(async (c) => {
  const locale = getLocale(c);
  const { t } = weatherMessages.resolve([locale]);
  const { person } = auth.getCaller(c);
  if (!person) throw new Error("Only a person has the role that opens this page");
  const id = c.req.param("id") ?? "";
  const locations = (await weatherService.location.saved.list({ userId: person.id })).items;
  const active = locations.find((location) => location.id === id);
  const forecasts = await placeForecasts(locations, active !== undefined, (location) =>
    weatherService.forecast.get({ lat: String(location.lat), lon: String(location.lon) }),
  );
  const format = weatherFormat(locale, t, new Date());
  const places = locations.map((location, index) => format.place(location, forecasts[index]));
  const activeWeather = active ? forecasts[locations.indexOf(active)] : null;

  if (!active) {
    c.status(404);
    c.header("Cache-Control", "private, no-store");
  }
  return () => (
    <Layout
      c={c}
      fullWidth
      ui="v2"
      title={[{ title: t.start, href: "/" }, { title: t.appName, href: "/app/weather" }, { title: active?.name ?? t.notFound }]}
    >
      <WeatherScreen
        places={places}
        missing={!active}
        open={
          active
            ? {
                id: active.id,
                name: active.name,
                state: active.state,
                lat: active.lat,
                lon: active.lon,
                geoapify: Boolean(active.provenance),
              }
            : null
        }
        weather={activeWeather && active ? format.weather(activeWeather, active) : null}
      />
    </Layout>
  );
});
