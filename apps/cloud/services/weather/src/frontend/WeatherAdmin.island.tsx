import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { readSettingsError } from "@k2b/ui";
import { Canvas, createDraft, Input, type NavProps, Notice, Pane, Text, UnsavedBar, useLocale, useToast } from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { weatherMessages } from "../messages";

/** The stored Weather settings as the server read them; numbers stay text while the person types. */
export type WeatherAdminValues = {
  "weather.default_lat": string;
  "weather.default_lon": string;
  "weather.cache_minutes": string;
};

type Key = keyof WeatherAdminValues;

export type WeatherAdminProps = {
  /** The admin bar as the server built it with `adminNavigation(c)`. */
  nav: NavProps;
  initial: WeatherAdminValues;
  /** `unreadable[key]` marks a stored value this application cannot read; `initial` then holds the value in use. */
  unreadable: Partial<Record<Key, boolean>>;
};

/**
 * `/admin/weather` on @k2b/ui v2: the place widgets fall back to and how long a forecast is reused, as setting rows.
 * No head (head rule): the admin bar's current entry names the page. A change shows the floating bar with Discard and
 * Save.
 *
 * Ported under the MOCKUP-PORT standard from the settings page of Core's administration (cloud-dev/core-admin-v2-settings
 * v2, "Grundeinstellungen › Allgemein"): sections with a quiet head and a quiet line, rows with name and hint on the
 * left and the control on the right; markup inside a Canvas, styled by styles/admin.port.css.
 */
export default function WeatherAdmin(props: WeatherAdminProps) {
  const locale = useLocale();
  const t = () => weatherMessages.resolve([locale()]).t;
  const toast = useToast();
  const draft = createDraft<WeatherAdminValues>({ ...props.initial });
  const [errors, setErrors] = createSignal<Record<string, string>>({});
  const set = (key: Key, value: string) => {
    draft.set(key, value);
    if (!errors()[key]) return;
    const { [key]: _cleared, ...rest } = errors();
    setErrors(rest);
  };
  const anyUnreadable = () => Object.values(props.unreadable).some(Boolean);
  const save = async (value: WeatherAdminValues) => {
    const changed = (Object.keys(value) as Key[]).filter((key) => draft.changed(key));
    const updates: Record<string, unknown> = {};
    for (const key of changed) updates[key] = key === "weather.cache_minutes" ? Number(value[key]) : value[key];
    // A changed field whose stored value cannot be read replaces that value explicitly.
    const replaceUnreadable = changed.filter((key) => props.unreadable[key]);
    const response = await apiClient.admin.settings.$put({ json: replaceUnreadable.length > 0 ? { updates, replaceUnreadable } : updates });
    if (!response.ok) {
      const { message, fields } = await readSettingsError(response, t().saveFailedHttp({ status: response.status }));
      setErrors(fields);
      throw new Error(message);
    }
    toast(t().settingsSaved, { status: "ok" });
  };
  /** The row's hint, or the warning when a stored value of the row cannot be read here. */
  const hint = (keys: Key[], text: string) =>
    keys.some((key) => props.unreadable[key]) ? <Text tone="warn">{t().settingUnreadableShort}</Text> : text;
  const error = (keys: Key[]) =>
    keys
      .map((key) => errors()[key])
      .filter(Boolean)
      .join(" ") || undefined;
  return (
    <AdminWorkspace nav={props.nav}>
      <Pane label={t().appName} scrollKey="admin-weather">
        <Show when={anyUnreadable()}>
          <Notice tone="warn">{t().settingUnreadable}</Notice>
        </Show>
        <Canvas label={t().appName}>
          <div class="wx-admin">
            <section class="wx-ad-sec" aria-labelledby="wx-ad-location">
              <h3 id="wx-ad-location">{t().defaultLocation}</h3>
              <p class="wx-ad-lead">{t().defaultLocationDescription}</p>
              <div class="wx-ad-row">
                <div class="wx-ad-name">
                  <b>{t().coordinates}</b>
                  <p>{hint(["weather.default_lat", "weather.default_lon"], t().coordinatesHint)}</p>
                </div>
                <div class="wx-ad-value">
                  <div class="wx-ad-pair">
                    <Input
                      name="weather.default_lat"
                      label={t().latitude}
                      inputMode="decimal"
                      value={draft.value()["weather.default_lat"]}
                      placeholder={t().latitude}
                      onInput={(value) => set("weather.default_lat", value)}
                    />
                    <Input
                      name="weather.default_lon"
                      label={t().longitude}
                      inputMode="decimal"
                      value={draft.value()["weather.default_lon"]}
                      placeholder={t().longitude}
                      onInput={(value) => set("weather.default_lon", value)}
                    />
                  </div>
                  <Show when={error(["weather.default_lat", "weather.default_lon"])}>
                    {(message) => (
                      <p class="wx-ad-error" role="alert">
                        {message()}
                      </p>
                    )}
                  </Show>
                </div>
              </div>
              <div class="wx-ad-row">
                <div class="wx-ad-name">
                  <b>{t().locationSearch}</b>
                  <p>{t().locationSearchHint}</p>
                </div>
                <div class="wx-ad-value" data-link-alone="">
                  <Text href="/admin/base/places">{t().locationSearchOpen}</Text>
                </div>
              </div>
            </section>
            <section class="wx-ad-sec" aria-labelledby="wx-ad-refresh">
              <h3 id="wx-ad-refresh">{t().refresh}</h3>
              <p class="wx-ad-lead">{t().forecastSource}</p>
              <div class="wx-ad-row">
                <div class="wx-ad-name">
                  <b>{t().cacheMinutes}</b>
                  <p>{hint(["weather.cache_minutes"], t().cacheMinutesDescription)}</p>
                </div>
                <div class="wx-ad-value">
                  <Input
                    name="weather.cache_minutes"
                    label={t().cacheMinutes}
                    type="number"
                    min={1}
                    max={1440}
                    value={draft.value()["weather.cache_minutes"]}
                    onInput={(value) => set("weather.cache_minutes", value)}
                    end={<Text muted>{t().minutes}</Text>}
                  />
                  <Show when={error(["weather.cache_minutes"])}>
                    {(message) => (
                      <p class="wx-ad-error" role="alert">
                        {message()}
                      </p>
                    )}
                  </Show>
                </div>
              </div>
            </section>
          </div>
        </Canvas>
        <UnsavedBar draft={draft} onSave={save} />
      </Pane>
    </AdminWorkspace>
  );
}
