import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Button, Chip, Notice, Pane, SelectionBar, StatusRow, Table, Tabs, Text, UnsavedBar, Workspace } from "../src/v2";

// An article list as in the approved mockup (cloud-dev/selection-bar): views in the head, the list's statement and its
// filters in the status row, a table that chooses rows, the floating bar of what is chosen, and the save bar of a
// changed stock. Hooks on `window` put it into each state.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Set before the fixture mounts: the list stands in a split inside a column whose status row holds the filters. */
    __selNested?: boolean;
    /** Set before the fixture mounts: the list is a column of a split that scrolls, a notice over its endless table. */
    __selSplit?: boolean;
    /**
     * Set before the fixture mounts: the list stands inside a column of a split, under a line of text, in a split of its
     * own or in a plain pane. That outer column scrolls, not the list's.
     */
    __selDeep?: "split" | "pane";
    /** Set before the fixture mounts: the head's end holds a second deed beside the primary, as a busy list's head does. */
    __selHead?: boolean;
    /** Set before the fixture mounts: what is chosen and whether a change waits as the page opens. */
    __selStart?: { chosen: number; unsaved: boolean };
    __sel: {
      choose: (count: number) => void;
      /** A number of its own for the bar, past the rows of this list. */
      count: (count: number) => void;
      all: () => void;
      words: (long: boolean) => void;
      unsaved: (on: boolean) => void;
      fail: (on: boolean) => void;
      busy: (on: boolean) => void;
      /** The action of this name cannot be taken, for this reason; without a name all can. */
      lock: (label?: string, reason?: string) => void;
      did: string[];
    };
  }
}

const rows = Array.from({ length: 50 }, (_, index) => ({
  id: `A-${10234 + index * 7}`,
  name: `Schraube M6 × 20 · ${index + 1}`,
  stock: (index * 37) % 900,
}));
const short = [
  { label: "Verschieben", icon: "folder-symlink" },
  { label: "Etiketten drucken", icon: "printer" },
  { label: "Exportieren", icon: "download" },
];
const long = [
  { label: "In ein anderes Lager umbuchen", icon: "arrows-exchange" },
  { label: "Etiketten für den Versand drucken", icon: "printer" },
  { label: "Als CSV-Datei mit allen Feldern exportieren", icon: "download" },
  { label: "Preis und Bestand gemeinsam ändern", icon: "edit" },
];

const root = document.getElementById("root");
if (!root) throw new Error("selection-bar: #root is missing");
// the list in a split inside a column whose status row holds the filters, as Files does
const nested = window.__selNested === true;
const split = window.__selSplit === true;
const deep = window.__selDeep;
const start = window.__selStart;
render(() => {
  const [chosen, setChosen] = createSignal<readonly string[]>(rows.slice(0, start?.chosen ?? 0).map((row) => row.id));
  const [everything, setEverything] = createSignal(false);
  const [number, setNumber] = createSignal<number>();
  const [words, setWords] = createSignal(short);
  const [unsaved, setUnsaved] = createSignal(start?.unsaved ? 1 : 0);
  const [failed, setFailed] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [locked, setLocked] = createSignal<{ label?: string; reason?: string }>({});
  const did: string[] = [];
  window.__sel = {
    count: setNumber,
    choose: (count) => {
      setNumber(undefined);
      setEverything(false);
      setChosen(rows.slice(0, count).map((row) => row.id));
    },
    all: () => {
      setChosen(rows.map((row) => row.id));
      setEverything(true);
    },
    words: (on) => setWords(on ? long : short),
    unsaved: (on) => setUnsaved(on ? 1 : 0),
    fail: setFailed,
    busy: setBusy,
    lock: (label, reason) => setLocked({ label, reason }),
    did,
  };
  const list = () => (
    <Pane
      label="Artikel"
      head={
        <Bar
          start={
            <Tabs
              label="Ansichten"
              items={[
                { label: "Alle", count: 312, href: "#alle", current: true },
                { label: "Knapp", count: 14, href: "#knapp" },
              ]}
            />
          }
          end={
            <>
              {window.__selHead === true ? <Button icon="arrow-back-up">Retoure erfassen</Button> : undefined}
              <Button variant="primary" icon="plus" floats>
                Neuer Artikel
              </Button>
            </>
          }
        />
      }
      status={
        <StatusRow
          lead="312 Artikel"
          filters={
            <>
              <Button variant="ghost" icon="building-warehouse">
                Alle Lager
              </Button>
              <Button variant="ghost" icon="arrows-sort">
                Name
              </Button>
            </>
          }
        />
      }
    >
      {split ? (
        <Notice tone="warn" title="2 Lieferungen warten">
          Sie kamen am Montag an.
        </Notice>
      ) : undefined}
      <Table
        label="Artikel"
        virtual={split ? {} : undefined}
        rows={rows}
        rowKey={(row) => row.id}
        select={{
          selected: chosen(),
          onChange: (keys) => {
            setEverything(false);
            setChosen(keys);
          },
          all: "Alle Artikel",
          row: (row) => row.name,
        }}
        columns={[
          { title: "Artikel", cell: (row) => row.name },
          { title: "Nummer", cell: (row) => row.id },
          { title: "Bestand", cell: (row) => `${row.stock} Stück` },
          // a chip in every row: the bar floats over chips on purpose
          { title: "Zustand", cell: (row) => (row.stock < 40 ? <Chip status="warn">knapp</Chip> : <Chip>frei</Chip>) },
        ]}
        phone={(row) => ({ lines: [row.name, row.id] })}
      />
      <UnsavedBar changes={{ count: unsaved, discard: () => setUnsaved(0), save: async () => setUnsaved(0) }} />
      <SelectionBar
        count={number() ?? chosen().length}
        all={chosen().length === rows.length ? { total: 312, selected: everything(), onSelect: () => setEverything(true) } : undefined}
        actions={words().map((action, index) => ({
          ...action,
          primary: index === 0,
          disabled: action.label === locked().label,
          reason: action.label === locked().label ? locked().reason : undefined,
          busy: busy() && index === 0,
          onClick: () => did.push(action.label),
        }))}
        more={[
          { label: "Duplizieren", icon: "copy", onClick: () => did.push("Duplizieren") },
          { label: "Löschen", icon: "trash", danger: true, onClick: () => did.push("Löschen") },
        ]}
        onClear={() => {
          setEverything(false);
          setChosen([]);
        }}
        failure={
          failed() ? { title: "Nicht verschoben", reason: "Lager Süd hat keinen Platz mehr.", onRetry: () => did.push("retry") } : undefined
        }
      />
    </Pane>
  );
  return (
    <Workspace primary={{ label: "Neuer Artikel", icon: "plus" }}>
      {deep ? (
        <Pane.Split>
          <Pane label="Ablage">
            <Text>Alle Artikel im Lager Süd.</Text>
            {deep === "split" ? <Pane.Split>{list()}</Pane.Split> : list()}
          </Pane>
          <Pane label="Artikel im Detail">
            <Button>Öffnen</Button>
          </Pane>
        </Pane.Split>
      ) : split ? (
        <Pane.Split>
          {list()}
          <Pane label="Artikel im Detail">
            <Button>Öffnen</Button>
          </Pane>
        </Pane.Split>
      ) : nested ? (
        <Pane
          label="Ablage"
          status={
            <StatusRow
              lead="Ablage"
              filters={
                <Button variant="ghost" icon="folder">
                  Ordner
                </Button>
              }
            />
          }
        >
          <Pane.Split>{list()}</Pane.Split>
        </Pane>
      ) : (
        list()
      )}
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
