import { createSignal } from "solid-js";
import { Band, Choice, DateTimeInput, Field, Input, Pane, TimeInput, Workspace } from "../src/v2";

// A time of day and the days of a week, as a shift's dialog asks them: a start and an end beside a text field on one
// row, and seven days as one row of chips. Each change lands in `window.__deeds`, so a test reads what applied.

declare global {
  interface Window {
    __deeds?: string[];
  }
}

const did = (deed: string) => {
  window.__deeds = [...(window.__deeds ?? []), deed];
};

const days = [
  { value: "1", label: "Montag", short: "Mo" },
  { value: "2", label: "Dienstag", short: "Di" },
  { value: "3", label: "Mittwoch", short: "Mi" },
  { value: "4", label: "Donnerstag", short: "Do" },
  { value: "5", label: "Freitag", short: "Fr" },
  { value: "6", label: "Samstag", short: "Sa" },
  { value: "0", label: "Sonntag", short: "So" },
];

export function Demo() {
  const [start, setStart] = createSignal("09:00");
  const [end, setEnd] = createSignal("17:00");
  const [chosen, setChosen] = createSignal(["1"]);
  const [from, setFrom] = createSignal("2026-12-01T09:30");
  return (
    <Workspace>
      <Pane label="Schicht">
        <Band>
          <Field.Row>
            <Field name="start" label="Beginn">
              <TimeInput
                value={start()}
                placeholder="09:00"
                onInput={(value) => {
                  setStart(value);
                  did(`start:${value}`);
                }}
              />
            </Field>
            <Field name="end" label="Ende">
              <TimeInput
                dayEnd
                value={end()}
                placeholder="17:00"
                onInput={(value) => {
                  setEnd(value);
                  did(`end:${value}`);
                }}
              />
            </Field>
          </Field.Row>
          <Field.Row>
            <Field name="title" label="Titel">
              <Input value="Theke" />
            </Field>
            <Field name="free" label="Frei">
              <TimeInput placeholder="12:00" />
            </Field>
          </Field.Row>
          <Field name="from" label="Von">
            <DateTimeInput
              value={from()}
              onInput={(value) => {
                setFrom(value);
                did(`from:${value}`);
              }}
            />
          </Field>
          <Field name="days" label="Wochentage" hint="Jeder Tag wird eine eigene Schicht.">
            <Choice
              name="days"
              multiple
              inline
              options={days}
              value={chosen()}
              onChange={(values) => {
                setChosen(values);
                did(`days:${values.join(",")}`);
              }}
            />
          </Field>
        </Band>
      </Pane>
    </Workspace>
  );
}
