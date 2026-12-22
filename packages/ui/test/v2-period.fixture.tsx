import { createSignal } from "solid-js";
import { addPeriodDays } from "../src/inputs/period";
import { LocaleProvider } from "../src/intl/locale";
import { Bar } from "../src/v2/layout";
import { field, type PeriodPreset, type PeriodValue } from "../src/v2/list-query";
import { PeriodPanel, PeriodPicker } from "../src/v2/period-picker";

const presets = [
  { value: "today", label: "Heute" },
  { value: "yesterday", label: "Gestern" },
  { value: "this-week", label: "Diese Woche" },
  { value: "last-7-days", label: "Letzte 7 Tage", resolve: (today) => ({ from: addPeriodDays(today, -6), to: today }) },
  { value: "this-month", label: "Dieser Monat" },
  { value: "last-month", label: "Vormonat" },
  { value: "this-quarter", label: "Dieses Quartal" },
  { value: "last-quarter", label: "Vorquartal" },
  { value: "this-year", label: "Dieses Jahr" },
  { value: "last-year", label: "Vorjahr" },
] as const satisfies readonly PeriodPreset[];
type Value = PeriodValue<(typeof presets)[number]["value"]>;

// Berlin is already on the 20th. The browser runs on the other side of midnight.
const clock = { now: new Date("2026-12-19T23:30:00Z"), timeZone: "Europe/Berlin", max: "today" };
const invoice = field.dateRange({ label: "Rechnungsdatum", presets, ...clock, openEnded: true });
const report = field.dateRange({ label: "Zeitraum", presets, ...clock, maxDays: 92 });

export const PeriodForm = (props: { locale: string }) => {
  const [value, setValue] = createSignal<Value>({ kind: "range", from: "2026-11-11", to: "2026-12-11" });
  const [controlled, setControlled] = createSignal<Value>({ kind: "preset", preset: "this-quarter" });
  const [open, setOpen] = createSignal(false);
  const [events, setEvents] = createSignal<string[]>([]);
  const record = (event: string) => setEvents((before) => [...before, event]);
  return (
    <LocaleProvider locale={props.locale}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          record("submitted");
        }}
      >
        <Bar
          start={
            <PeriodPicker
              {...invoice}
              value={value()}
              onChange={(next) => {
                setValue(next);
                record("apply");
              }}
              onRemove={() => record("remove")}
            />
          }
        />
        <PeriodPanel
          {...report}
          value={controlled()}
          onChange={(next) => {
            setControlled(next);
            record("report");
          }}
          open={open()}
          onOpenChange={setOpen}
          trigger={(Trigger) => <Trigger class="custom">Auswertung</Trigger>}
        />
        <PeriodPicker {...clock} label="Gesperrt" value={value()} presets={presets} disabled onChange={() => record("disabled")} />
        <PeriodPicker
          label="Login"
          now={clock.now}
          timeZone={clock.timeZone}
          presets={[{ value: "never", label: "Nie" }]}
          value={{ kind: "preset", preset: "never" }}
          onChange={(next) => record(JSON.stringify(next))}
        />
        <PeriodPicker label="Datum" max="2026-10-12" now={clock.now} onChange={(next) => record(JSON.stringify(next))} />
        <div id="events">{events().join(",")}</div>
        <div id="applied">{JSON.stringify(value())}</div>
        <div id="controlled" data-open={open()}>
          {JSON.stringify(controlled())}
        </div>
      </form>
    </LocaleProvider>
  );
};
