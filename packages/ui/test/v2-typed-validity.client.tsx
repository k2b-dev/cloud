import { createEffect, createMemo, createSignal, type JSX, Match, onCleanup, Show, Switch } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import {
  Button,
  createTypedFields,
  DateInput,
  DateTimeInput,
  Field,
  Input,
  Pane,
  Presets,
  Section,
  Text,
  TimeInput,
  type TypedFieldHandle,
  type TypedFields,
  Workspace,
} from "../src/v2";

// Pages that send without a form and ask each typed field whether it holds text it did not apply. `__k2Log` holds what
// the fields said and what the page sent, in order: "from right false", "from 2026-11-30", "sent 2026-11-02 …".

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Log?: string[];
    /** The answers of `pending()` that differ from the one before, for all fields and for those named "end", in order. */
    __k2Pending?: { all: boolean[]; end: boolean[] };
  }
}
window.__k2Log = [];
window.__k2Pending = { all: [], end: [] };
/** Follows `pending()` as a bar of unsaved changes does. */
const follow = (typed: TypedFields) => {
  const [all, end] = [createMemo(() => typed.pending()), createMemo(() => typed.pending("end"))];
  createEffect(() => window.__k2Pending!.all.push(all()));
  createEffect(() => window.__k2Pending!.end.push(end()));
};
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

/** The page sets the value a field already holds: by a quick value under it, and by a button of its own. */
const Again = () => {
  const due = typed("due", "2026-12-24");
  const start = typed("start", "2026-12-24T09:30");
  const day = typed("day", "2026-12-24");
  const time = typed("time", "09:00");
  const moment = typed("moment", "2026-12-24T14:00");
  const fields: { day?: TypedFieldHandle; time?: TypedFieldHandle; moment?: TypedFieldHandle } = {};
  const Days = (props: { onPick: (day: string) => void; value: string; children: JSX.Element }) => (
    <Presets
      label="Tag"
      value={props.value}
      options={[
        { value: "2026-12-24", label: "Heiligabend" },
        { value: "2026-12-31", label: "Silvester" },
      ]}
      onPick={props.onPick}
    >
      {props.children}
    </Presets>
  );
  return (
    <Pane label="Lieferung">
      <Section title="Lieferung">
        <Field label="Fällig" name="due">
          <Days value={due.value()} onPick={due.setValue}>
            <DateInput value={due.value()} onInput={due.onInput} onValidityChange={due.onValidityChange} />
          </Days>
        </Field>
        <Field label="Beginn" name="start">
          <Days value={start.value().slice(0, 10)} onPick={(next) => start.setValue(`${next}${start.value().slice(10)}`)}>
            <DateTimeInput value={start.value()} onInput={start.onInput} onValidityChange={start.onValidityChange} />
          </Days>
        </Field>
        <Field label="Liefertag" name="day">
          <DateInput
            ref={(handle) => {
              fields.day = handle;
            }}
            value={day.value()}
            onInput={day.onInput}
            onValidityChange={day.onValidityChange}
          />
        </Field>
        <Field label="Uhrzeit ab" name="time">
          <TimeInput
            ref={(handle) => {
              fields.time = handle;
            }}
            value={time.value()}
            onInput={time.onInput}
            onValidityChange={time.onValidityChange}
          />
        </Field>
        <Field label="Abholung" name="moment">
          <DateTimeInput
            ref={(handle) => {
              fields.moment = handle;
            }}
            value={moment.value()}
            onInput={moment.onInput}
            onValidityChange={moment.onValidityChange}
          />
        </Field>
        <Button
          onClick={() => {
            day.setValue("2026-12-24");
            time.setValue("09:00");
            moment.setValue("2026-12-24T14:00");
            for (const field of Object.values(fields)) field.reset();
          }}
        >
          Verwerfen
        </Button>
        <Button
          onClick={() => {
            moment.setValue("");
            fields.moment?.reset();
          }}
        >
          Abholung leeren
        </Button>
      </Section>
    </Pane>
  );
};

/** A button below its fields asks them all with `createTypedFields` and saves only what they show. */
const Saving = () => {
  const typed = createTypedFields();
  follow(typed);
  const [starts, setStarts] = createSignal(false);
  const [start, setStart] = createSignal("2026-11-02");
  const [expires, setExpires] = createSignal(root?.dataset.expires ?? "");
  const [handover, setHandover] = createSignal("2026-11-02T09:30");
  const [alarm, setAlarm] = createSignal("08:00");
  const save = () =>
    log(typed.check() ? `saved ${[starts() ? start() : "-", expires() || "never", handover(), alarm()].join(" ")}` : "nothing saved");
  const shortcut = (event: KeyboardEvent) => event.key === "s" && event.ctrlKey && (event.preventDefault(), save());
  document.addEventListener("keydown", shortcut);
  onCleanup(() => document.removeEventListener("keydown", shortcut));
  return (
    <Pane label="Zugang">
      <Section title="Zugang">
        <typed.Fields>
          <Show when={starts()}>
            <Field label="Gilt ab">
              <DateInput value={start()} onInput={setStart} />
            </Field>
          </Show>
          <Field label="Läuft ab">
            <DateInput value={expires()} onInput={setExpires} />
          </Field>
          <Field label="Übergabe" hint="Der Zugang gilt ab diesem Moment.">
            <DateTimeInput value={handover()} onInput={setHandover} />
          </Field>
          <TimeInput label="Weckzeit" value={alarm()} onInput={setAlarm} />
        </typed.Fields>
        <Field label="Name">
          <Input value="Nachtlauf" />
        </Field>
        <Button variant="primary" onClick={save}>
          Speichern
        </Button>
        <Button onClick={() => setStarts(!starts())}>Beginn</Button>
      </Section>
    </Pane>
  );
};

/**
 * A moment, a deadline whose time may stay open, and a moment without a `Field`. A button saves them with
 * `createTypedFields`, or the browser sends them in a `<form>`.
 */
const Moments = (props: { native?: boolean }) => {
  const typed = createTypedFields();
  follow(typed);
  const [start, setStart] = createSignal(root?.dataset.expires ?? "");
  const [due, setDue] = createSignal("");
  const [end, setEnd] = createSignal("");
  const save = () => log(typed.check() ? `saved ${[start(), due(), end()].map((value) => value || "none").join(" ")}` : "nothing saved");
  const shortcut = (event: KeyboardEvent) => event.key === "s" && event.ctrlKey && (event.preventDefault(), save());
  document.addEventListener("keydown", shortcut);
  onCleanup(() => document.removeEventListener("keydown", shortcut));
  const Fields = () => (
    <>
      <Field label="Beginn" name="start">
        <DateTimeInput value={start()} onInput={setStart} onValidityChange={(right) => log(`start right ${right}`)} />
      </Field>
      <Field label="Fällig" name="due">
        <DateTimeInput timeOptional value={due()} onInput={setDue} />
      </Field>
      <typed.Fields name="end">
        <DateTimeInput label="Ende" name="end" value={end()} onInput={setEnd} />
      </typed.Fields>
    </>
  );
  const send = (event: SubmitEvent & { currentTarget: HTMLFormElement }) => {
    event.preventDefault();
    const sent = new FormData(event.currentTarget);
    log(`sent ${["start", "due", "end"].map((name) => sent.get(name) || "none").join(" ")}`);
  };
  return (
    <Pane label="Termin">
      <Section title="Termin">
        <Show
          when={props.native}
          fallback={
            <typed.Fields>
              <Fields />
              <Button variant="primary" onClick={save}>
                Speichern
              </Button>
            </typed.Fields>
          }
        >
          <form onSubmit={send}>
            <Fields />
            <Button variant="primary" type="submit">
              Speichern
            </Button>
          </form>
        </Show>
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
        <Switch fallback={<Absence />}>
          <Match when={root.dataset.scene === "shift"}>
            <Shift />
          </Match>
          <Match when={root.dataset.scene === "again"}>
            <Again />
          </Match>
          <Match when={root.dataset.scene === "saving"}>
            <Saving />
          </Match>
          <Match when={root.dataset.scene === "moments"}>
            <Moments />
          </Match>
          <Match when={root.dataset.scene === "moments-form"}>
            <Moments native />
          </Match>
        </Switch>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
