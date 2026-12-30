import { createSignal, For, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import {
  Button,
  Chip,
  Dialog,
  Field,
  Inline,
  Lookup,
  type LookupLoad,
  Pane,
  Picker,
  Section,
  Select,
  TagsInput,
  Workspace,
} from "../src/v2";

// One field that searches while a person types, alone on a page or in a dialog (`#dialog`), or at the end of a long one
// (`#dialog&long`), where its list opens above it: `#part=` names it. With `#lookup` a `Lookup` stands below it, and
// `__looked` holds what is chosen there. The name of each entry is its value too. Nobody can choose the people in
// `#away=`. `__chosen` holds what is chosen, `__ms` how long the next answers take. With `__hold` an answer comes only
// when the test gives it from `__pressAnswers`, in any order and as often as it likes, also one that the field no longer
// waits for. Time stands still between two presses until the test moves `__clock`, however busy the machine is.

export type Part = "select" | "closing" | "options" | "eight" | "picker" | "lookup" | "one" | "tags" | "chips";
declare global {
  interface Window {
    __k2Mounted?: boolean;
    __chosen: readonly string[];
    __looked: readonly string[];
    __ms: number;
    __clock: number;
    __hold?: boolean;
    __pressAnswers: { query: string; give: () => void }[];
  }
}

const people = ["Ada", "Ben", "Clara", "Dario", "Edda", "Finn", "Greta", "Henri", "Ida", "Jonas"].flatMap((given) =>
  ["Albers", "Brandt", "Conrad", "Ebert", "Falk"].map((family) => `${given} ${family}`),
);
window.__ms = 0;
window.__clock = 10_000;
performance.now = () => window.__clock;
window.__pressAnswers = [];
const options = new URLSearchParams(location.hash.slice(1));
const away = options.get("away")?.split(",") ?? [];
const load: LookupLoad = (query, { limit }) => {
  const found = people.filter((name) => name.toLowerCase().includes(query.toLowerCase())).slice(0, limit);
  // new objects every time, as an answer of a server has
  const answer = () => ({
    items: found.map((name) => ({
      value: name,
      label: name,
      meta: `${name.toLowerCase().replace(" ", ".")}@werk.example`,
      ...(away.includes(name) ? { unavailable: "On leave" } : {}),
    })),
  });
  return new Promise((done) => {
    if (window.__hold) window.__pressAnswers.push({ query, give: () => done(answer()) });
    else setTimeout(() => done(answer()), window.__ms);
  });
};

const Fields = () => {
  const [chosen, setChosen] = createSignal<string[]>(options.get("chosen")?.split(",").filter(Boolean) ?? []);
  window.__chosen = chosen();
  const choose = (next: string[]) => {
    window.__chosen = next;
    setChosen(next);
  };
  const known = () => chosen().map((name) => ({ value: name, label: name }));
  const common = { placeholder: "Search people", load };
  const fields: Record<Part, () => JSX.Element> = {
    select: () => <Select multiple openOnFocus {...common} value={chosen()} known={known()} onChange={choose} />,
    closing: () => <Select multiple {...common} value={chosen()} known={known()} onChange={choose} />,
    options: () => <Select multiple search placeholder="Search people" value={chosen()} options={people} onChange={choose} />,
    // eight options or more open with a search at the top of their list
    eight: () => <Select multiple placeholder="Search people" value={chosen()} options={people} onChange={choose} />,
    picker: () => (
      <Picker label="Team" {...common} value={chosen()} known={known()} onChange={choose}>
        Team
      </Picker>
    ),
    lookup: () => <Lookup label="People" load={load} value={chosen()} known={known()} onChange={choose} />,
    one: () => <Lookup label="People" single load={load} value={chosen()} known={known()} onChange={choose} />,
    tags: () => <TagsInput value={chosen()} suggestions={people} onChange={choose} />,
    chips: () => (
      <Inline wrap>
        <For each={chosen()}>
          {(name) => <Chip remove={{ name, onClick: () => choose(chosen().filter((other) => other !== name)) }}>{name}</Chip>}
        </For>
      </Inline>
    ),
  };
  const part = (options.get("part") ?? "select") as Part;
  return part === "lookup" || part === "one" || part === "chips" ? (
    fields[part]()
  ) : (
    <Field label="People" name="people">
      {fields[part]()}
    </Field>
  );
};

const Below = () => {
  const [looked, setLooked] = createSignal<string[]>([]);
  window.__looked = [];
  return (
    <Lookup
      label="Guests"
      load={load}
      value={looked()}
      onChange={(next) => {
        window.__looked = next;
        setLooked(next);
      }}
    />
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("second-press: #root is missing");
render(
  () => (
    <LocaleProvider locale="en">
      <Workspace>
        <Pane label="Task">
          {options.has("dialog") ? (
            <Dialog title="Add people" open onOpenChange={() => {}} foot={<Button variant="primary">Add</Button>}>
              {options.has("long") && <div style={{ height: "900px", flex: "none" }} />}
              <Fields />
              {options.has("long") && <div style={{ height: "60px", flex: "none" }} />}
            </Dialog>
          ) : (
            <Section title="People">
              <Fields />
              {options.has("lookup") && <Below />}
            </Section>
          )}
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
