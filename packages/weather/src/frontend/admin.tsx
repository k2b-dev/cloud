import type { AuthContext } from "@k2b/cloud/server";
import { getLocale } from "@k2b/cloud/server";
import { settingsService } from "@k2b/cloud/services";
import { AdminLayout, adminNavigation } from "@k2b/cloud/ssr";
import { ssr } from "../config";
import { weatherMessages } from "../messages";
import WeatherAdmin from "./WeatherAdmin.island";

export default ssr<AuthContext>(async (c) => {
  const { t } = weatherMessages.resolve([getLocale(c)]);
  const { items } = await settingsService.entry.list({ filter: { group: "weather" }, locale: getLocale(c) });
  const entries = new Map(items.map((entry) => [entry.key, entry]));
  const text = (key: string, fallback: string) => String(entries.get(key)?.value ?? fallback);
  const unreadable = (key: string) => entries.get(key)?.unreadable === true;

  return () => (
    <AdminLayout c={c} ui="v2" title={t.appName}>
      <WeatherAdmin
        nav={adminNavigation(c)}
        initial={{
          "weather.default_lat": text("weather.default_lat", ""),
          "weather.default_lon": text("weather.default_lon", ""),
          "weather.cache_minutes": text("weather.cache_minutes", "30"),
        }}
        unreadable={{
          "weather.default_lat": unreadable("weather.default_lat"),
          "weather.default_lon": unreadable("weather.default_lon"),
          "weather.cache_minutes": unreadable("weather.cache_minutes"),
        }}
      />
    </AdminLayout>
  );
});
