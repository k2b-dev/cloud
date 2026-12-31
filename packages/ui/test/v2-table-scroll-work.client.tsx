import { createSignal, DEV, type Owner } from "solid-js";
import { render } from "solid-js/web";
import { type Column, Pane, Table, Workspace } from "../src/v2";

// Counts the work of a scrolled table (src/v2/table-scroll-work.browser.test.ts). All names are invented.

type Entry = { id: string; name: string; person: string; team: string };
/** What ran again during the steps: how often, by its source, and how many values its memos read. */
type Work = { runs: Record<string, number>; reads: number };

declare global {
  interface Window {
    __work: {
      /** Runs `steps` and returns the work of everything that stood before each of them. */
      count: (steps: readonly (() => void)[]) => Promise<Work>;
      rename: (index: number, name: string) => void;
      showTeam: (shown: boolean) => void;
      window: (on: boolean) => void;
      /** Shows this many loading rows, or the rows again. As many as there are rows keeps the rows of the window. */
      load: (rows: number | undefined) => void;
    };
  }
}

// Solid's development build hands out every memo and effect before it runs first, so the library needs no counter.
let step = 0;
let work: Work | undefined;
interface Counted extends Owner {
  fn?: (value: unknown) => unknown;
  sources?: readonly unknown[] | null;
  pure?: boolean;
}
if (!DEV) throw new Error("scroll work: needs the development build of Solid");
DEV.hooks.afterCreateOwner = (owner) => {
  const counted: Counted = owner;
  const run = counted.fn;
  if (!run) return;
  const made = step;
  const source = run.toString().replaceAll(/\s+/g, " ").slice(0, 160);
  counted.fn = (value) => {
    const next = run(value);
    if (work && made < step) {
      work.runs[source] = (work.runs[source] ?? 0) + 1;
      if (counted.pure) work.reads += counted.sources?.length ?? 0;
    }
    return next;
  };
};

const root = document.getElementById("root");
if (!root) throw new Error("scroll work: #root is missing");
const two = location.search.includes("two");

const entry = (index: number): Entry => ({
  id: `E-${index}`,
  name: `Entry ${index}`,
  person: `Person ${index}`,
  team: `Team ${index % 7}`,
});
const name: Column<Entry> = { title: "Name", width: { min: 160, default: 240 }, cell: (row) => row.name };
const person: Column<Entry> = {
  title: "Person",
  width: { min: 140, default: 200 },
  cell: (row) => (two ? { lines: [row.person, row.team] } : row.person),
};
const team: Column<Entry> = { title: "Team", width: { min: 100, default: 120 }, cell: (row) => `of ${row.team}` };

const Page = () => {
  const [rows, setRows] = createSignal<readonly Entry[]>(Array.from({ length: 400 }, (_, index) => entry(index)));
  const [withTeam, setWithTeam] = createSignal(false);
  const [windowed, setWindowed] = createSignal(true);
  const [loading, setLoading] = createSignal<number>();
  window.__work = {
    count: async (steps) => {
      const counted: Work = { runs: {}, reads: 0 };
      for (const take of steps) {
        step += 1;
        work = counted;
        take();
        // what follows a scroll a frame later belongs to it
        for (let frame = 0; frame < 3; frame += 1) await new Promise((done) => requestAnimationFrame(done));
        work = undefined;
      }
      return counted;
    },
    rename: (index, name) => setRows((rows) => rows.map((row, at) => (at === index ? { ...row, name } : row))),
    showTeam: setWithTeam,
    window: setWindowed,
    load: setLoading,
  };
  return (
    <Workspace>
      <Pane label="Entries">
        <Table
          label="Entries"
          rows={rows()}
          rowKey={(row) => row.id}
          columns={withTeam() ? [team, name, person] : [name, person]}
          virtual={windowed() ? { lines: two ? 2 : 1 } : undefined}
          loading={loading() === undefined ? undefined : { rows: loading(), lines: two ? 2 : 1 }}
          open={(row) => ({ href: `#${row.id}` })}
          phone={(row) => ({ lines: [row.name, row.person] })}
        />
      </Pane>
    </Workspace>
  );
};
render(() => <Page />, root);
