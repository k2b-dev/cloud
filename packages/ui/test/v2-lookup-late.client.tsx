import { createSignal, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Combobox, Dialog, Field, Lookup, type LookupLoad, Pane, Select, Workspace } from "../src/v2";

// One field that loads its matches while a person types (`#part=`), in a form in a dialog. The first match for "ma" is another
// one than for "mar". Every search stands in `loads` with the time it was asked at; the next one of `waits` says after how many
// milliseconds it answers or fails, and without one the test answers it. A search answers also when the field no longer waits
// for it, as a slow server does. `field` is what the field said when it asked. `changes` holds every `onChange` of the
// application, and `sent` and `closed` count what the form and the dialog did. `reset` forgets all of it, and what is chosen.
// `put` is the application that changes the text of a Combobox, or who is chosen in the others, and it keeps only the first
// `room` letters of a typed text.

export type Part = "custom" | "only" | "lookup" | "one" | "select" | "several";
type Load = { query: string; field: string; at: number; aborted: boolean; answer: () => void; fail: () => void };
/** After how many milliseconds a search answers, or fails. */
export type Wait = number | "fail" | { fail: number };
declare global {
  interface Window {
    __k2Mounted?: boolean;
    __late: {
      loads: Load[];
      waits: Wait[];
      changes: string[];
      sent: number;
      closed: number;
      reset: () => void;
      put: (text: string) => void;
      room: number;
    };
  }
}

const NAMES = ["Alma Berg", "Mara Brandt", "Marc Ebert", "Marta Falk", "Martin Haas", "Norma Kern", "Otto Lang"];
window.__late = { loads: [], waits: [], changes: [], sent: 0, closed: 0, reset: () => {}, put: () => {}, room: 100 };
const late = window.__late;
const load: LookupLoad = (query, { signal, limit }) =>
  new Promise((done, fail) => {
    const found = NAMES.filter((name) => name.toLowerCase().includes(query.toLowerCase())).slice(0, limit);
    const entry: Load = {
      query,
      field: document.querySelector<HTMLInputElement>('input[role="combobox"], input[type="search"]')?.value ?? "",
      at: performance.now(),
      aborted: false,
      answer: () => done({ items: found.map((name) => ({ value: name, label: name })) }),
      fail: () => fail(new Error("offline")),
    };
    late.loads.push(entry);
    signal.addEventListener("abort", () => {
      entry.aborted = true;
    });
    const wait = late.waits.shift();
    if (wait === "fail") entry.fail();
    else if (typeof wait === "number") setTimeout(entry.answer, wait);
    else if (wait) setTimeout(entry.fail, wait.fail);
  });

const Fields = (props: { part: Part }) => {
  const [text, setText] = createSignal("");
  const [chosen, setChosen] = createSignal<string[]>([]);
  late.reset = () => {
    setText("");
    setChosen([]);
    Object.assign(late, { loads: [], waits: [], changes: [], sent: 0, closed: 0 });
  };
  late.put = (next) => {
    setText(next);
    setChosen(next ? [next] : []);
  };
  const typed = (next: string, item?: { value: string }) => {
    late.changes.push(`${next}|${item?.value ?? ""}`);
    setText(next.slice(0, late.room));
  };
  const take = (next: string[]) => {
    late.changes.push(next.join(","));
    setChosen(next);
  };
  const known = () => chosen().map((name) => ({ value: name, label: name }));
  const parts: Record<Part, () => JSX.Element> = {
    custom: () => <Combobox value={text()} onChange={typed} load={load} />,
    only: () => <Combobox allowCustom={false} value={text()} onChange={typed} load={load} />,
    lookup: () => <Lookup label="People" value={chosen()} known={known()} onChange={take} load={load} />,
    one: () => <Lookup label="People" single value={chosen()} known={known()} onChange={take} load={load} />,
    select: () => (
      <Select placeholder="Search people" value={chosen()[0] ?? ""} known={known()} onChange={(next) => take([next])} load={load} />
    ),
    several: () => <Select multiple placeholder="Search people" value={chosen()} known={known()} onChange={take} load={load} />,
  };
  return (
    <Field label="People" name="people">
      {parts[props.part]()}
    </Field>
  );
};

const left = () => {
  late.closed += 1;
};

const root = document.getElementById("root");
if (!root) throw new Error("lookup-late: #root is missing");
render(
  () => (
    <LocaleProvider locale="en">
      <Workspace>
        <Pane label="Task">
          <Dialog title="Add people" open onOpenChange={left} foot={<Button>Add</Button>}>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                late.sent += 1;
              }}
            >
              <Fields part={(new URLSearchParams(location.hash.slice(1)).get("part") ?? "custom") as Part} />
            </form>
          </Dialog>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
