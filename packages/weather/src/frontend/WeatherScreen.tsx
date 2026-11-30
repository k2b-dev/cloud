import { cloudIdMessages, useCloudIdCopy } from "@k2b/cloud/browser/cloud-id";
import { V2WorkspaceNavigation } from "@k2b/cloud/ssr/islands";
import { navigateTo } from "@k2b/ssr/nav";
import {
  type Action,
  Button,
  Canvas,
  Choice,
  Dialog,
  Field,
  Icon,
  Lookup,
  Menu,
  type MenuEntry,
  Nav,
  type NavGroup,
  Notice,
  Pane,
  RangeBar,
  Text,
  useLocale,
  useToast,
  Workspace,
} from "@k2b/ui/v2";
import { createSignal, For, type JSX, Show } from "solid-js";
import { apiClient } from "@/api/client";
import { weatherMessages } from "../messages";
import DayChart from "./_components/DayChart";
import RadarCard from "./_components/RadarCard";
import { buildDisplayUrl } from "./params";
import { temperatureColor, temperatureStops, toneColor, type WeatherTone } from "./weather-scale";
import type { GeoResult, WeatherNow, WeatherOpen, WeatherPlace } from "./weather-view";

export type WeatherScreenProps = {
  places: readonly WeatherPlace[];
  /** The open location; none on the overview, and none when the address names a location that is not saved. */
  open: WeatherOpen | null;
  /** The address named a location that is not among the saved ones. */
  missing?: boolean;
  /** The forecast of the open location; null when the provider had none. */
  weather: WeatherNow | null;
};

const messageOf = async (response: { json: () => Promise<unknown> }, fallback: string) => {
  const body: unknown = await response.json().catch(() => null);
  return body && typeof body === "object" && "message" in body && typeof body.message === "string" ? body.message : fallback;
};
const geoKey = (place: GeoResult) => JSON.stringify([place.name, place.lat, place.lon]);

/**
 * Weather on v2, ported from the approved mockup cloud-dev/wetter-ort-v2 (styles/weather-place.port.css): the saved
 * places in the sidebar with "Ort hinzufügen" as its main action (the floating button on the phone), and the open
 * place as one drawing in a Canvas: its name with the menu, now as the screen's figure, the day, the week and the
 * hours, and beside them what was measured, the radar and the sources. There is no head: the place's name is the
 * first line of its content. Adding a place and setting up the wall display are dialogs; removing asks first.
 */
export default function WeatherScreen(props: WeatherScreenProps) {
  const locale = useLocale();
  const t = () => weatherMessages.resolve([locale()]).t;
  const toast = useToast();
  const cloudId = useCloudIdCopy();
  const [adding, setAdding] = createSignal(false);
  const [displaying, setDisplaying] = createSignal(false);

  const groups = (): NavGroup[] =>
    props.places.length === 0
      ? []
      : [
          {
            label: t().locations,
            items: props.places.map((place) => ({
              // two places of the same name ("Neustadt") read apart by their state
              label:
                place.state && props.places.some((other) => other !== place && other.name === place.name)
                  ? `${place.name}, ${place.state}`
                  : place.name,
              icon: place.icon,
              href: `/app/weather/${place.id}`,
              current: place.id === props.open?.id,
              count: place.temperature ?? undefined,
            })),
          },
        ];
  // "Ort hinzufügen" stands once: at the top of the sidebar, and floating on the phone
  const add: Action = { label: t().addLocation, icon: "map-pin-plus", onClick: () => setAdding(true) };

  const remove = async (id: string) => {
    if (!(await Dialog.confirm({ title: t().removeLocationConfirm, confirm: t().removeLocation }))) return;
    const response = await apiClient.locations[":id"].$delete({ param: { id } }).catch(() => null);
    if (!response?.ok) {
      toast(t().notRemoved, { status: "bad" });
      return;
    }
    toast(t().locationRemoved, { status: "ok" });
    navigateTo("/app/weather");
  };
  // the place's deeds: the wall display, the Cloud ID, and removing it
  const menu = (open: WeatherOpen): MenuEntry[] => [
    { label: t().displaySettings, icon: "device-tv", onClick: () => setDisplaying(true) },
    ...(cloudId.available()
      ? [
          {
            label: cloudIdMessages.resolve([locale()]).t.copy,
            icon: "id",
            onClick: () => cloudId.copy({ type: "weather.location", id: open.id }),
          },
        ]
      : []),
    { label: t().removeLocation, icon: "trash", danger: true, onClick: () => void remove(open.id) },
  ];

  return (
    <>
      <V2WorkspaceNavigation label={props.open?.name ?? t().appName} groups={groups()} />
      <Workspace sidebar={<Nav title={t().appName} icon="temperature-celsius" primary={add} groups={groups()} />} primary={add}>
        <Pane label={props.open ? t().weatherFor({ name: props.open.name }) : t().appName} scrollKey={`weather-${props.open?.id ?? ""}`}>
          <Canvas label={props.open ? t().weatherFor({ name: props.open.name }) : t().appName}>
            <div class="wxp">
              <Show
                when={props.open}
                fallback={
                  props.missing ? (
                    <Statement icon="map-pin-off" title={t().locationNotFound} text={t().locationNotFoundDescription} />
                  ) : (
                    <Statement icon="map-pin" title={t().noLocationsTitle} text={t().noLocationsDescription}>
                      {/* the phone adds through the floating button; the stylesheet hides this one there */}
                      <span class="wxp-add">
                        <Button variant="primary" icon="map-pin-plus" onClick={() => setAdding(true)}>
                          {t().addLocation}
                        </Button>
                      </span>
                    </Statement>
                  )
                }
              >
                {(open) => (
                  <>
                    <Hero open={open()} weather={props.weather} menu={<Menu label={t().locationOptions} items={menu(open())} />} />
                    <Show
                      when={props.weather}
                      fallback={
                        // the place's name and menu stay above, so a place without a forecast can still be removed
                        <Statement icon="cloud-off" title={t().weatherUnavailable} text={t().weatherUnavailableGermany}>
                          <Button icon="refresh" onClick={() => window.location.reload()}>
                            {t().retry}
                          </Button>
                        </Statement>
                      }
                    >
                      {(weather) => <WeatherRecord open={open()} weather={weather()} />}
                    </Show>
                  </>
                )}
              </Show>
            </div>
          </Canvas>
        </Pane>
      </Workspace>
      <AddLocationDialog open={adding()} onOpenChange={setAdding} />
      <Show when={props.open}>
        {(open) => <DisplayDialog open={displaying()} onOpenChange={setDisplaying} lat={open().lat} lon={open().lon} />}
      </Show>
    </>
  );
}

/** One quiet statement where the content would stand: no place yet, a place that is not saved, no forecast. */
function Statement(props: { icon: string; title: string; text: string; children?: JSX.Element }) {
  return (
    <div class="wxp-none">
      <Icon name={props.icon} />
      <h2>{props.title}</h2>
      <p>{props.text}</p>
      {props.children}
    </div>
  );
}

/**
 * The first lines of a place: its name with its state and station and the place's menu, then now as the screen's
 * one figure, its sign in the colour of the weather, today's high and low, and what stands out as a sign and words.
 */
function Hero(props: { open: WeatherOpen; weather: WeatherNow | null; menu: JSX.Element }) {
  const locale = useLocale();
  const t = () => weatherMessages.resolve([locale()]).t;
  const meta = () => [props.open.state, props.weather ? `${t().station} ${props.weather.station}` : null].filter(Boolean).join(" · ");
  return (
    <div class="wxp-hero">
      <div class="wxp-place">
        <div>
          <h1 class="wxp-name">{props.open.name}</h1>
          <Show when={meta()}>
            <p class="wxp-meta">{meta()}</p>
          </Show>
        </div>
        {props.menu}
      </div>
      <Show when={props.weather}>
        {(w) => (
          <div class="wxp-now">
            <span>
              <span class="wxp-sign">
                <Icon name={w().icon} color={toneColor(w().tone)} />
              </span>
              <span class="wxp-figure">{w().temperature}</span>
              <span class="wxp-cond">{w().condition}</span>
            </span>
            <Show when={w().today}>
              {(today) => (
                <span class="wxp-facts">
                  <span>
                    {t().high} <b>{today().high}</b>
                  </span>
                  <span>
                    {t().low} <b>{today().low}</b>
                  </span>
                </span>
              )}
            </Show>
            <For each={w().alerts}>
              {(alert) => (
                <span class="wxp-alert">
                  <Icon name={alert.kind === "rain" ? "droplet" : "wind"} color={toneColor(alert.kind === "rain" ? "rain" : "plain")} />
                  {alert.text}
                </span>
              )}
            </For>
          </div>
        )}
      </Show>
    </div>
  );
}

/** A sign in the colour of its weather and its words; on the phone the words of a day give way to the sign's name. */
const Sign = (props: { icon: string; tone: WeatherTone; condition: string }) => (
  <span class="wxp-sg">
    <Icon name={props.icon} label={props.condition} color={toneColor(props.tone)} />
    <span aria-hidden="true">{props.condition}</span>
  </span>
);

/** A value with a small sign in its colour, such as rain with a drop; none is a quiet dash. */
const Value = (props: { class: string; icon?: string; color?: string; value: string; none?: boolean }) => (
  <span class={`wxp-v ${props.class}`} data-none={props.none ? "" : undefined}>
    <Show when={!props.none && props.icon}>
      <Icon name={props.icon!} color={props.color} />
    </Show>
    {props.value}
  </span>
);

/** The open place: the day, the week on one scale, the hours, and beside them what was measured, the radar and sources. */
function WeatherRecord(props: { open: WeatherOpen; weather: WeatherNow }) {
  const locale = useLocale();
  const t = () => weatherMessages.resolve([locale()]).t;
  const w = () => props.weather;
  // the week's one scale: every day's bar stands on the coldest low and the warmest high of the week
  const week = (): [number, number] => [Math.min(...w().daily.map((day) => day.low)), Math.max(...w().daily.map((day) => day.high))];
  const rain = "droplet";
  return (
    <>
      {/* the full day from 560 px of room, the phone's quieter day below it: the stylesheet shows one of the two. The
          drawing's own words are decoration; its label says the day in a sentence, and the rows below hold the values. */}
      <Show when={w().hourly.length > 1}>
        <div
          class="wxp-day"
          role="img"
          aria-label={t().dayAhead({
            now: `${w().temperature} ${w().condition}`,
            from: w().hourly[0]?.temperature ?? w().temperature,
            to: w().hourly.at(-1)?.temperature ?? w().temperature,
          })}
        >
          <div class="wx-day-wide">
            <DayChart hours={w().hourly} rain={t().rainChance} locale={locale()} />
          </div>
          <div class="wx-day-phone">
            <DayChart hours={w().hourly} rain={t().rainChance} locale={locale()} compact />
          </div>
        </div>
      </Show>
      <div class="wxp-split">
        <div class="wxp-main">
          <section class="wxp-sec wxp-week" aria-label={t().sevenDayForecast}>
            <h2>{t().sevenDayForecast}</h2>
            <Show when={w().daily.length > 0} fallback={<p>{t().noForecast}</p>}>
              <For each={w().daily}>
                {(day, index) => (
                  <div class="wxp-wk">
                    <span class="dy" data-today={index() === 0 ? "" : undefined}>
                      {day.day}
                    </span>
                    <Sign icon={day.icon} tone={day.tone} condition={day.condition} />
                    <span class="lo">{day.lowText}</span>
                    <RangeBar from={day.low} to={day.high} domain={week()} stops={temperatureStops} decorative />
                    <span class="hi">{day.highText}</span>
                    <Value class="rn" icon={rain} color={toneColor("rain")} value={day.rain} none={day.rainChance === null} />
                    <Value class="sn" value={day.sunshine} />
                  </div>
                )}
              </For>
            </Show>
          </section>
          <section class="wxp-sec wxp-hours" aria-label={t().nextHours}>
            <h2>{t().nextHours}</h2>
            <Show when={w().hourly.length > 0} fallback={<p>{t().noForecast}</p>}>
              <For each={w().hourly}>
                {(hour, index) => (
                  <div class="wxp-hr">
                    <span class="tm" data-now={index() === 0 ? "" : undefined}>
                      {hour.time}
                    </span>
                    <Sign icon={hour.icon} tone={hour.tone} condition={hour.condition} />
                    <Value class="dg" icon="temperature" color={temperatureColor(hour.degrees)} value={hour.temperature} />
                    <Value class="rn" icon={rain} color={toneColor("rain")} value={hour.rain} none={hour.rainChance === null} />
                  </div>
                )}
              </For>
            </Show>
          </section>
        </div>
        <div class="wxp-side">
          <section class="wxp-sec" aria-label={t().measuredNow}>
            <h2>{t().measuredNow}</h2>
            <dl class="wxp-dl">
              <For
                each={[
                  [t().humidity, w().humidity],
                  [t().wind, w().wind],
                  [t().clouds, w().clouds],
                  [t().precipitation, w().rain],
                  [t().pressure, w().pressure],
                  [t().dewPoint, w().dewPoint],
                  [t().visibility, w().visibility],
                  [t().sunshine, w().sunshine],
                ]}
              >
                {([label, value]) => (
                  <>
                    <dt>{label}</dt>
                    <dd>{value}</dd>
                  </>
                )}
              </For>
            </dl>
          </section>
          <section class="wxp-sec" aria-label={t().rainRadar}>
            <h2>{t().rainRadar}</h2>
            <RadarCard showLegend locale={locale()} />
          </section>
          <Show when={props.open.geoapify}>
            <p class="wxp-src">
              {t().location}: <a href="https://www.geoapify.com/">Geoapify</a> ·{" "}
              <a href="https://www.openstreetmap.org/copyright">{t().openStreetMap}</a>
            </p>
          </Show>
        </div>
      </div>
    </>
  );
}

/** Find a German city and save it; the search loads while the person types (at least three characters). */
function AddLocationDialog(props: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const locale = useLocale();
  const t = () => weatherMessages.resolve([locale()]).t;
  const toast = useToast();
  const found = new Map<string, GeoResult>();
  const [chosen, setChosen] = createSignal<string>();
  const [saving, setSaving] = createSignal(false);
  const [searchError, setSearchError] = createSignal<string>();
  const close = (open: boolean) => {
    if (!open) {
      setChosen(undefined);
      setSearchError(undefined);
    }
    props.onOpenChange(open);
  };
  const save = async () => {
    const place = found.get(chosen() ?? "");
    if (!place || saving()) return;
    setSaving(true);
    try {
      const response = await apiClient.locations.$post({
        json: { name: place.name, state: place.state, lat: place.lat, lon: place.lon, provenance: place.provenance },
      });
      if (!response.ok) {
        // the reason stays in the dialog, where the person can pick another city
        setSearchError(await messageOf(response, t().addLocationFailed));
        return;
      }
      const { id } = (await response.json()) as { id: string };
      toast(t().locationAdded, { status: "ok" });
      close(false);
      navigateTo(`/app/weather/${id}`);
    } catch {
      // offline or the request broke off: the dialog stays open and says the city was not added
      setSearchError(t().addLocationFailed);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog
      title={t().addLocation}
      open={props.open}
      onOpenChange={close}
      foot={
        <>
          <Button onClick={() => close(false)}>{t().cancel}</Button>
          <Button variant="primary" busy={saving()} disabled={!chosen()} onClick={() => void save()}>
            {t().add}
          </Button>
        </>
      }
    >
      {/* k2b-ui gap: Lookup shows only its own "could not load" for a failed search, not the reason the server gave
          (such as when the search budget is back); the reason stands in a notice above it until Lookup can say it. */}
      <Show when={searchError()}>
        {(message) => (
          <Notice tone="warn" title={t().citySearchFailed}>
            {message()}
          </Notice>
        )}
      </Show>
      {/* k2b-ui gap: Lookup picks several values and has no single-select form; the place keeps the last one chosen. It
          also has no hint of its own, so the minimum of three letters stands as a quiet line under it. */}
      <Lookup
        label={t().locationSearch}
        value={chosen() ? [chosen()!] : []}
        minChars={3}
        onChange={(values) => setChosen(values.at(-1))}
        load={async (query, { signal, limit }) => {
          const response = await apiClient.geo.search.$get({ query: { q: query.trim(), country: "DE" } }, { init: { signal } });
          if (!response.ok) {
            const message = await messageOf(response, t().citySearchFailed);
            setSearchError(message);
            throw new Error(message);
          }
          setSearchError(undefined);
          const places = ((await response.json()) as GeoResult[]).slice(0, limit);
          for (const place of places) found.set(geoKey(place), place);
          return {
            items: places.map((place) => ({
              value: geoKey(place),
              label: place.name,
              meta: [place.state, place.country].filter(Boolean).join(", ") || undefined,
            })),
          };
        }}
      />
      <Text type="meta">{t().citySearchMinimum}</Text>
      <Text type="meta" href="https://www.geoapify.com/">
        Geoapify
      </Text>
      <Text type="meta" href="https://www.openstreetmap.org/copyright">
        OpenStreetMap
      </Text>
    </Dialog>
  );
}

/** How the wall display looks; it opens in a new window, where it stays full screen and refreshes on its own. */
function DisplayDialog(props: { open: boolean; onOpenChange: (open: boolean) => void; lat: number; lon: number }) {
  const locale = useLocale();
  const t = () => weatherMessages.resolve([locale()]).t;
  const [zoom, setZoom] = createSignal("2");
  const [theme, setTheme] = createSignal("dark");
  const [view, setView] = createSignal("simple");
  const openDisplay = () => {
    const settings = {
      zoom: Number.parseInt(zoom(), 10) as 1 | 2 | 3,
      theme: theme() === "light" ? ("light" as const) : ("dark" as const),
      detail: view() === "detail",
    };
    window.open(buildDisplayUrl(props.lat, props.lon, settings), "_blank");
    props.onOpenChange(false);
  };
  return (
    <Dialog
      title={t().displaySettings}
      open={props.open}
      onOpenChange={props.onOpenChange}
      foot={
        <>
          <Button onClick={() => props.onOpenChange(false)}>{t().cancel}</Button>
          <Button variant="primary" icon="external-link" onClick={openDisplay}>
            {t().openDisplay}
          </Button>
        </>
      }
    >
      <Field label={t().zoomLevel}>
        <Choice
          name="weather-display-zoom"
          value={zoom()}
          onChange={setZoom}
          options={[
            { value: "1", label: t().small },
            { value: "2", label: t().medium },
            { value: "3", label: t().large },
          ]}
        />
      </Field>
      <Field label={t().theme}>
        <Choice
          name="weather-display-theme"
          value={theme()}
          onChange={setTheme}
          options={[
            { value: "light", label: t().lightTheme },
            { value: "dark", label: t().darkTheme },
          ]}
        />
      </Field>
      <Field label={t().view}>
        <Choice
          name="weather-display-view"
          value={view()}
          onChange={setView}
          options={[
            { value: "simple", label: t().simple },
            { value: "detail", label: t().detailed },
          ]}
        />
      </Field>
    </Dialog>
  );
}
