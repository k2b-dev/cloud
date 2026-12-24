import { createSignal } from "solid-js";
import { Button, Choice, DateTimeInput, Dialog, Field, Input, Pane, Presets, Workspace } from "../src/v2";

// Quick values under a control (`Presets`), a moment whose time may stay open (`DateTimeInput timeOptional`), one choice
// as a row of chips (`Choice inline`) and the days of a week that fill their column (`wide`), as the dialogs of a task
// and an event ask them. Changes land in `window.__deeds`.

declare global {
  interface Window {
    __deeds?: string[];
  }
}

const week = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"].map((day) => ({
  value: day.slice(0, 2).toUpperCase(),
  label: day,
  short: day.slice(0, 2),
}));

const did = (deed: string) => {
  window.__deeds = [...(window.__deeds ?? []), deed];
};

export function Demo() {
  const [due, setDue] = createSignal("");
  const [minutes, setMinutes] = createSignal("60");
  const [template, setTemplate] = createSignal("blank");
  const [days, setDays] = createSignal(["DO"]);
  const changeDue = (value: string) => {
    setDue(value);
    did(`due:${value}`);
  };
  return (
    <Workspace>
      <Pane label="Aufgaben">
        <Dialog title="Neue Aufgabe" open wide onOpenChange={() => {}} foot={<Button variant="primary">Erstellen</Button>}>
          <Field label="Vorlage" name="template">
            <Choice
              name="template"
              inline
              value={template()}
              options={[
                { value: "blank", label: "Leer" },
                { value: "check", label: "Prüfung" },
                { value: "call", label: "Rückruf" },
              ]}
              onChange={(value) => {
                setTemplate(value);
                did(`template:${value}`);
              }}
            />
          </Field>
          <Field.Row>
            <Field label="Fällig" name="due">
              <Presets
                label="Fällig"
                value={due().slice(0, 10)}
                options={[
                  { value: "2027-01-06", label: "Heute" },
                  { value: "2027-01-07", label: "Morgen" },
                ]}
                onPick={(day) => changeDue(due().length > 10 ? `${day}${due().slice(10)}` : day)}
              >
                <DateTimeInput timeOptional timeZone="Europe/Berlin" value={due()} onInput={changeDue} />
              </Presets>
            </Field>
            <Field label="Schätzung" name="estimate" error={minutes() === "" ? "Eine Zahl fehlt." : undefined}>
              <Presets
                label="Schätzung"
                value={minutes()}
                options={[
                  { value: "30", label: "30 Min." },
                  { value: "60", label: "1 Std." },
                  { value: "120", label: "2 Std." },
                ]}
                onPick={setMinutes}
              >
                <Input type="number" min={1} value={minutes()} onInput={setMinutes} end="Minuten" />
              </Presets>
            </Field>
          </Field.Row>
          <Field.Row>
            <Field label="Wochentage" name="days">
              <Choice name="days" multiple inline wide options={week} value={days()} onChange={setDays} />
            </Field>
            <Field label="Ort" name="place">
              <Input placeholder="Raum oder Adresse" />
            </Field>
          </Field.Row>
        </Dialog>
      </Pane>
    </Workspace>
  );
}
