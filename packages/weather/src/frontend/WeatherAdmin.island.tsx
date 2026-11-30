import { AdminWorkspace } from "@k2b/cloud/ssr/islands";
import { readSettingsError } from "@k2b/ui";
import {
  Band,
  createDraft,
  Field,
  Input,
  type NavProps,
  Notice,
  Pane,
  Section,
  Text,
  UnsavedBar,
  useLocale,
  useToast,
} from "@k2b/ui/v2";
import { createSignal, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { weatherMessages } from "../messages";

/** The stored Weather settings as the server read them; numbers stay text while the person types. */
export type WeatherAdminValues = {
  "weather.default_lat": string;
  "weather.default_lon": string;
  "weather.cache_minutes": string;
};

export type WeatherAdminProps = {
  /** The admin bar as the server built it with `adminNavigation(c)`. */
  nav: NavProps;
  initial: WeatherAdminValues;
  /** `unreadable[key]` marks a stored value this application cannot read; `initial` then holds the value in use. */
  unreadable: Partial<Record<keyof WeatherAdminValues, boolean>>;
};

/**
 * `/admin/weather` on @k2b/ui v2: where the forecasts come from, the place widgets fall back to, and how long a
 * forecast is reused. No head (head rule): the admin bar's current entry names the page; the purpose is the first line
 * of the content, as in Core's settings areas (cloud-dev/core-admin-v2-settings v2). A change shows the floating bar
 * with Discard and Save.
 */
export default function WeatherAdmin(props: WeatherAdminProps) {
  const locale = useLocale();
  const t = () => weatherMessages.resolve([locale()]).t;
  const toast = useToast();
  const draft = createDraft<WeatherAdminValues>({ ...props.initial });
  const [errors, setErrors] = createSignal<Record<string, string>>({});
  const set = (key: keyof WeatherAdminValues, value: string) => {
    draft.set(key, value);
    if (!errors()[key]) return;
    const { [key]: _cleared, ...rest } = errors();
    setErrors(rest);
  };
  const unreadable = () => (Object.keys(props.unreadable) as (keyof WeatherAdminValues)[]).filter((key) => props.unreadable[key]);
  const save = async (value: WeatherAdminValues) => {
    const changed = (Object.keys(value) as (keyof WeatherAdminValues)[]).filter((key) => draft.changed(key));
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
  const hint = (key: keyof WeatherAdminValues, text: string) => (props.unreadable[key] ? t().settingUnreadableShort : text);
  return (
    <AdminWorkspace nav={props.nav}>
      <Pane label={t().appName} scrollKey="admin-weather">
        <Band>
          <Text muted>{t().adminPurpose}</Text>
          <Text href="/admin/base/places">{t().locationSearch}</Text>
        </Band>
        <Show when={unreadable().length > 0}>
          <Notice tone="warn">{t().settingUnreadable}</Notice>
        </Show>
        <Section title={t().defaultLocation} summary={t().defaultLocationDescription}>
          <Field name="weather.default_lat" label={t().latitude} hint={hint("weather.default_lat", t().latitudeHint)} error={errors()["weather.default_lat"]}>
            <Input
              inputMode="decimal"
              value={draft.value()["weather.default_lat"]}
              placeholder={t().exampleLatitude}
              onInput={(value) => set("weather.default_lat", value)}
            />
          </Field>
          <Field
            name="weather.default_lon"
            label={t().longitude}
            hint={hint("weather.default_lon", t().longitudeHint)}
            error={errors()["weather.default_lon"]}
          >
            <Input
              inputMode="decimal"
              value={draft.value()["weather.default_lon"]}
              placeholder={t().exampleLongitude}
              onInput={(value) => set("weather.default_lon", value)}
            />
          </Field>
        </Section>
        <Section title={t().refresh} summary={t().refreshDescription}>
          <Field
            name="weather.cache_minutes"
            label={t().cacheMinutes}
            optional={t().minutes}
            hint={hint("weather.cache_minutes", t().cacheMinutesDescription)}
            error={errors()["weather.cache_minutes"]}
          >
            <Input
              type="number"
              min={1}
              max={1440}
              value={draft.value()["weather.cache_minutes"]}
              onInput={(value) => set("weather.cache_minutes", value)}
            />
          </Field>
        </Section>
        <UnsavedBar draft={draft} onSave={save} />
      </Pane>
    </AdminWorkspace>
  );
}
