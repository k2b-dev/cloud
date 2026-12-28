import { createSignal } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import {
  Avatar,
  Button,
  Dialog,
  Field,
  Input,
  type LookupLoad,
  Pane,
  Picker,
  Section,
  Select,
  type SelectOption,
  TagsInput,
  Workspace,
} from "../src/v2";
import type { LookupItem } from "../src/v2/list-query";

// A form that chooses people, one or several, from a hundred (`Select` with `load`), topics from a list the page has
// (`search`), and a priority with icons (a plain Select). A dialog holds the same people. `__k2Loads` holds each search
// the app was asked for with its limit, `__k2Aborted` each one it no longer needed; `__k2LoadMs` and `__k2LoadFails`
// say how long the next loads take and that they fail; `__k2SelectSent` holds what the form sent, `__k2SelectChanges` every
// `change` a form hears.

declare global {
  interface Window {
    __k2Loads?: string[];
    __k2Aborted?: string[];
    __k2LoadMs?: number;
    __k2LoadFails?: boolean;
    __k2SelectSent?: [string, string][];
    __k2SelectChanges?: string[];
  }
}

const first = ["Ada", "Ben", "Clara", "Dario", "Edda", "Finn", "Greta", "Henri", "Ida", "Jonas"];
const last = ["Alt", "Brandt", "Conrad", "Dörr", "Engel", "Falk", "Gruber", "Haas", "Ilić", "Jung"];
const hues = ["#2563eb", "#7c3aed", "#059669", "#d97706", "#be123c"];
export const people: LookupItem[] = [
  ...first.flatMap((given, row) =>
    last.map((family, column) => {
      const name = `${given} ${family}`;
      return {
        value: `p${row}${column}`,
        label: name,
        meta: `${given}.${family}@werk.example`.toLowerCase(),
        face: { avatar: { name, color: hues[(row + column) % hues.length] } },
      };
    }),
  ),
  {
    value: "long",
    label: "Maximiliane-Henriette von Hohenstein-Wittgenau zu Lauterbach",
    meta: "maximiliane-henriette.von-hohenstein-wittgenau@werk.example",
    face: { avatar: { name: "Maximiliane-Henriette von Hohenstein-Wittgenau zu Lauterbach", color: "#0e7490" } },
  },
  { value: "away", label: "Zoë Zander", unavailable: "nicht mehr dabei", face: { avatar: { name: "Zoë Zander", color: "#52525b" } } },
];
const known = (...values: string[]) => people.filter((person) => values.includes(person.value));

const load: LookupLoad = (query, { signal, limit }) =>
  new Promise((done, fail) => {
    window.__k2Loads ??= [];
    window.__k2Aborted ??= [];
    window.__k2Loads.push(`${query}|${limit}`);
    const timer = setTimeout(() => {
      if (window.__k2LoadFails) return fail(new Error("offline"));
      const words = query.toLowerCase();
      done({ items: people.filter((person) => person.label.toLowerCase().includes(words)).slice(0, limit) });
    }, window.__k2LoadMs ?? 10);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      window.__k2Aborted!.push(query);
    });
  });

const topics: SelectOption[] = [
  { value: "launch", label: "Markteinführung", color: "#2563eb" },
  { value: "paper", label: "Papierlieferanten", color: "#7c3aed" },
  { value: "cafe", label: "Café im Erdgeschoss", color: "#d97706", meta: "Gäste" },
];
const priorities: SelectOption[] = [
  { value: "none", label: "Keine", icon: "minus" },
  { value: "urgent", label: "Dringend", icon: "alert-circle", color: "#dc2626" },
  { value: "high", label: "Hoch", icon: "arrow-up", color: "#d97706" },
  { value: "low", label: "Niedrig", icon: "arrow-down", color: "#2563eb" },
];

/** Topics to choose in a dialog, as a bulk action asks for them. */
const TopicDialog = () => {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Themen zuweisen</Button>
      <Dialog title="Themen zuweisen" open={open()} onOpenChange={setOpen} foot={<Button variant="primary">Zuweisen</Button>}>
        <Field label="Themen">
          <Select multiple search placeholder="Themen suchen" options={topics} />
        </Field>
      </Dialog>
    </>
  );
};

/** `long`: the form with sixty topics to look through; `entered`: fields whose list opens with the focus; `line` and `line-filled`: `oneLine`; `tags`: a `TagsInput` that suggests the sixty topics. */
export type Scene = "picker" | "form" | "empty" | "many" | "long" | "entered" | "dialog" | "line" | "line-filled" | "tags";
const sixty: SelectOption[] = Array.from({ length: 60 }, (_, index) => ({ value: `t${index}`, label: `Thema ${index + 1}` }));

const Form = (props: { scene: Scene }) => {
  const [team, setTeam] = createSignal<string[]>(
    props.scene === "many"
      ? ["p00", "p11", "long", "p22", "p33", "p44", "p55", "p66", "p77", "p88", "p99"]
      : props.scene === "form"
        ? ["p00"]
        : [],
  );
  const chosen = props.scene === "empty" ? [] : ["p01", "long"];
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        window.__k2SelectSent = [...new FormData(event.currentTarget).entries()].map(([name, value]) => [name, String(value)]);
      }}
      onChange={(event) => {
        window.__k2SelectChanges ??= [];
        if (event.target instanceof HTMLInputElement) window.__k2SelectChanges.push(event.target.name || "assignees");
      }}
    >
      <Section title="Eintrag">
        <Field label="Titel" name="title">
          <Input value="Messestand planen" />
        </Field>
        <Field label="Zuständig" name="assignees" hint="Sie sehen den Eintrag in ihrer Übersicht.">
          <Select multiple placeholder="Personen suchen" noResults="Niemand gefunden" value={chosen} known={known(...chosen)} load={load} />
        </Field>
        <Field label="Team" name="team">
          <Select
            multiple
            placeholder="Personen suchen"
            noResults="Niemand gefunden"
            value={team()}
            onChange={setTeam}
            known={known(...team())}
            load={load}
          />
        </Field>
        <Field.Row>
          <Field label="Ansprechperson" name="contact" required>
            <Select placeholder="Person suchen" noResults="Niemand gefunden" load={load} />
          </Field>
          <Field label="Vertretung" name="deputy">
            <Select
              placeholder="Person suchen"
              noResults="Niemand gefunden"
              value={props.scene === "empty" ? "" : "p12"}
              known={known("p12")}
              load={load}
            />
          </Field>
        </Field.Row>
        <Field.Row>
          <Field label="Themen" name="topics">
            <Select
              multiple
              search
              placeholder="Themen suchen"
              options={props.scene === "long" ? sixty : topics}
              value={props.scene === "form" || props.scene === "many" ? ["launch"] : []}
            />
          </Field>
          <Field label="Priorität" name="priority">
            <Select options={priorities} value={props.scene === "empty" ? "none" : "urgent"} />
          </Field>
        </Field.Row>
        <Field label="Gesperrt" name="locked">
          <Select multiple disabled placeholder="Personen suchen" value={["p13", "p14"]} known={known("p13", "p14")} load={load} />
        </Field>
        <Select
          label="Beobachtet"
          variant="subtle"
          multiple
          placeholder="Personen suchen"
          value={["p15"]}
          known={known("p15")}
          load={load}
        />
      </Section>
      <Section title="Senden">
        <Button type="submit" variant="primary">
          Speichern
        </Button>
        <button type="reset" class="k2-btn">
          Zurücksetzen
        </button>
      </Section>
    </form>
  );
};

/** People, topics and one lead as lists that are there as soon as someone enters them (`openOnFocus`). */
const Entered = () => {
  const [open, setOpen] = createSignal(false);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Neue Aufgabe</Button>
      <Dialog title="Neue Aufgabe" open={open()} onOpenChange={setOpen} wide foot={<Button variant="primary">Erstellen</Button>}>
        <Field label="Titel" name="title">
          <Input value="Messestand planen" />
        </Field>
        <Field label="Themen" name="topics">
          <Select multiple search openOnFocus placeholder="Themen suchen" noResults="Kein Thema gefunden" options={topics} />
        </Field>
        <Field label="Zuständig" name="assignees">
          <Select
            multiple
            openOnFocus
            placeholder="Personen suchen"
            noResults="Niemand gefunden"
            value={["p01"]}
            known={known("p01")}
            load={load}
          />
        </Field>
        <Field label="Leitung" name="lead">
          <Select openOnFocus placeholder="Person suchen" noResults="Niemand gefunden" load={load} />
        </Field>
      </Dialog>
    </>
  );
};

/** People in a field that stays one line however many are chosen (`oneLine`). */
/** `filled`: opens with somebody no first page brings and a value without a name; the page takes three at most. */
const Line = (props: { filled?: boolean }) => {
  const [open, setOpen] = createSignal(false);
  const [chosen, setChosen] = createSignal<string[]>(props.filled ? ["p95", "x-7f3a"] : []);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Neuer Chat</Button>
      <Dialog title="Neuer Chat" open={open()} onOpenChange={setOpen} wide foot={<Button variant="primary">Starten</Button>}>
        <Field label="Personen" hint="Sie sehen den Chat.">
          <Select
            multiple
            oneLine
            openOnFocus
            placeholder="Personen auswählen"
            noResults="Niemand gefunden"
            value={chosen()}
            onChange={(next: string[]) => setChosen(props.filled ? next.slice(0, 3) : next)}
            known={known(...chosen())}
            load={load}
          />
        </Field>
        <Field label="Name">
          <Input />
        </Field>
      </Dialog>
    </>
  );
};

const Tags = () => {
  const [tags, setTags] = createSignal<string[]>([]);
  return (
    <Field label="Themen">
      <TagsInput value={tags()} onChange={setTags} suggestions={sixty.map((topic) => topic.label)} />
    </Field>
  );
};

const PeopleDialog = () => {
  const [open, setOpen] = createSignal(false);
  const [chosen, setChosen] = createSignal<string[]>([]);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Personen hinzufügen</Button>
      <Dialog title="Personen hinzufügen" open={open()} onOpenChange={setOpen} foot={<Button variant="primary">Hinzufügen</Button>}>
        <Field label="Personen">
          <Select multiple placeholder="Personen suchen" noResults="Niemand gefunden" value={chosen()} onChange={setChosen} load={load} />
        </Field>
      </Dialog>
    </>
  );
};

const Pick = () => {
  const [values, setValues] = createSignal(["p01"]);
  return (
    <div style={{ position: "fixed", top: "180px", left: "20%" }}>
      <Picker
        label="Team"
        placeholder="Person suchen"
        noResults="Niemand gefunden"
        value={values()}
        known={known("p01")}
        load={load}
        onChange={setValues}
      >
        <Avatar name="Ada Brandt" decorative />
        Ada Brandt
      </Picker>
    </div>
  );
};

export const SelectSearchFixture = (props: { scene: Scene }) => (
  <LocaleProvider locale="de">
    <Workspace>
      <Pane label="Eintrag bearbeiten">
        {props.scene === "dialog" ? (
          <TopicDialog />
        ) : props.scene === "picker" ? (
          <Pick />
        ) : props.scene === "tags" ? (
          <Tags />
        ) : props.scene === "entered" ? (
          <Entered />
        ) : props.scene === "line" || props.scene === "line-filled" ? (
          <Line filled={props.scene === "line-filled"} />
        ) : (
          <>
            <Form scene={props.scene} />
            <PeopleDialog />
          </>
        )}
      </Pane>
    </Workspace>
  </LocaleProvider>
);
