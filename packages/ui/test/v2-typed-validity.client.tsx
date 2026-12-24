import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, DateInput, DateTimeInput, Field, Pane, Section, Text, TimeInput, Workspace } from "../src/v2";

// Pages that send without a form and ask each typed field whether it holds text it did not apply. `__k2Log` holds what
// the fields said and what the page sent, in order: "from right false", "from 2026-11-30", "sent 2026-11-02 …".

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Log?: string[];
  }
}
window.__k2Log = [];
const log = (entry: string) => window.__k2Log!.push(entry);

/** A value with the word of its field on it, as a page keeps them. */
const typed = (name: string, start: string) => {
  const [value, setValue] = createSignal(start);
  const [right, setRight] = createSignal(true);
  return {
    value,
    right,
    setValue,
    onInput: (next: string) => {
      log(`${name} ${next || "empty"}`);
      setValue(next);
    },
    onValidityChange: (next: boolean) => {
      log(`${name} right ${next}`);
      setRight(next);
    },
  };
};

const Absence = () => {
  const from = typed("from", "2026-11-02");
  const until = typed("until", "2026-11-20");
  // The words come with the press: one that came or went when a field is left would move the button under the pointer.
  const [wrong, setWrong] = createSignal<{ from?: string; until?: string }>({});
  const say = (field: { right: () => boolean }) => (field.right() ? undefined : "Dieses Datum gibt es nicht.");
  const send = () => {
    setWrong({ from: say(from), until: say(until) });
    if (from.right() && until.right()) log(`sent ${from.value()} ${until.value()}`);
  };
  return (
    <Pane
      label="Abwesenheit"
      foot={
        <>
          <Button onClick={() => from.setValue("2026-12-01")}>Ab Dezember</Button>
          <Button variant="primary" onClick={send}>
            Einreichen
          </Button>
        </>
      }
    >
      <Section title="Abwesenheit">
        <Field.Row>
          <Field label="Von" name="from" error={wrong().from}>
            <DateInput value={from.value()} onInput={from.onInput} onValidityChange={from.onValidityChange} />
          </Field>
          <Field label="Bis" name="until" required error={wrong().until}>
            <DateInput value={until.value()} onInput={until.onInput} onValidityChange={until.onValidityChange} />
          </Field>
        </Field.Row>
      </Section>
    </Pane>
  );
};

/** The value and the word in one object: every answer of the page hands the same value back. */
const Together = () => {
  const [state, setState] = createSignal({ date: "2026-11-02", right: true });
  return (
    <Field label="Stichtag" name="together">
      <DateInput
        value={state().date}
        onInput={(date) => setState({ ...state(), date })}
        onValidityChange={(right) => {
          log(`together right ${right}`);
          setState({ ...state(), right });
        }}
      />
    </Field>
  );
};

const Shift = () => {
  const start = typed("start", "09:00");
  const [whole, setWhole] = createSignal(false);
  const moment = typed("moment", "2026-11-02T09:30");
  const [reminds, setReminds] = createSignal(true);
  const due = typed("due", "");
  const [entry, setEntry] = createSignal<{ id: string } | undefined>({ id: "E-1" });
  const reminder = typed("reminder", "");
  return (
    <Pane label="Schicht">
      <Section title="Schicht">
        <Field label="Beginn" name="start">
          <TimeInput value={start.value()} disabled={whole()} onInput={start.onInput} onValidityChange={start.onValidityChange} />
        </Field>
        <Button onClick={() => setWhole(!whole())}>Ganzer Tag</Button>
        <Field label="Übergabe" name="moment">
          <DateTimeInput value={moment.value()} onInput={moment.onInput} onValidityChange={moment.onValidityChange} />
        </Field>
        <Button onClick={() => moment.setValue("2026-12-01T14:00")}>Übergabe verschieben</Button>
        <Show when={reminds()} fallback={<Text>Ohne Erinnerung</Text>}>
          <Field label="Erinnern am" name="reminder">
            <DateTimeInput value={reminder.value()} onInput={reminder.onInput} onValidityChange={reminder.onValidityChange} />
          </Field>
        </Show>
        <Button onClick={() => setReminds(!reminds())}>Erinnerung</Button>
        <Together />
        <Field label="Fällig" name="due">
          <DateTimeInput timeOptional value={due.value()} onInput={due.onInput} onValidityChange={due.onValidityChange} />
        </Field>
        <Show when={entry()}>
          {(open) => (
            <Field label="Eintrag vom" name="entry">
              <DateInput value="2026-11-02" onValidityChange={(right) => log(`${open().id} right ${right}`)} />
            </Field>
          )}
        </Show>
        <Button onClick={() => setEntry(undefined)}>Eintrag schließen</Button>
      </Section>
    </Pane>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("typed validity: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Show when={root.dataset.scene === "shift"} fallback={<Absence />}>
          <Shift />
        </Show>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
