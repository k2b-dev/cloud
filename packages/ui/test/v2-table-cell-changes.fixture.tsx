import { createMemo, createSignal, type JSX, Show } from "solid-js";
import { type CellValue, Chip, type Column, Dot, Pane, Table, Text, Workspace } from "../src/v2";

// A table whose rows change while they are drawn (src/v2/table-cell-changes.browser.test.ts). All names are invented.

/** `note` is the second text of every cell; `lead` says whether the row has its person. */
export type Entry = { id: string; name: string; state: string; note?: string; lead: boolean };
/** `first` says what the name of a row is made of: its words (when not set), one element, or an element and words. */
/** `signs` gives every column without a mark or a person a sign before its words. */
export type Config = { virtual: boolean; count: number; personFirst?: boolean; first?: "element" | "parts"; signs?: boolean };

declare global {
  interface Window {
    __cells: {
      config: Config;
      rows: () => readonly Entry[];
      /** Gives the row a new object with the same key. */
      change: (index: number, patch: Partial<Entry>) => void;
      /** Gives every name without a note this second text. The rows keep their objects. */
      remark: (note: string | undefined) => void;
      /** Shows this many loading rows, or the rows again. As many as there are rows keeps the rows of the window. */
      load: (rows: number | undefined) => void;
      /** Opens the entries, or takes their links away. The rows and what their cells made stay. */
      link: (on: boolean) => void;
      /** Draws the whole table anew from the rows it has. */
      redraw: () => void;
    };
  }
}

const texts = (first: JSX.Element, second: string | undefined): CellValue => (second === undefined ? first : { lines: [first, second] });
const person: Column<Entry>["avatar"] = (row) => (row.lead ? { name: row.name } : undefined);
/** A mark belongs to a column, so it comes and goes for all rows at once: here with the lead of this row. */
const LEADS = 2;

export const CellChanges = (props: Config) => {
  const [rows, setRows] = createSignal<readonly Entry[]>(
    Array.from({ length: props.count }, (_, index) => ({ id: `E-${index}`, name: `Entry ${index}`, state: `State ${index}`, lead: false })),
  );
  const [loading, load] = createSignal<number>();
  const [linked, link] = createSignal(true);
  const [remark, setRemark] = createSignal<string>();
  const marked = createMemo(() => rows()[LEADS]?.lead);
  const [drawing, setDrawing] = createSignal(1);
  if (typeof window !== "undefined")
    Object.assign(window.__cells, {
      rows,
      change: (index: number, patch: Partial<Entry>) =>
        setRows((rows) => rows.map((row, at) => (at === index ? { ...row, ...patch } : row))),
      remark: setRemark,
      load,
      link,
      redraw: () => setDrawing((drawing) => drawing + 1),
    });
  const name = (row: Entry) =>
    props.first === "element" ? (
      <Text weight="strong">{row.name}</Text>
    ) : props.first === "parts" ? (
      <>
        <Dot status="ok" />
        {row.name}
      </>
    ) : (
      row.name
    );
  const icon = props.signs ? () => "clock" : undefined;
  const columns: Column<Entry>[] = [
    {
      title: "Entry",
      width: { min: 160, default: 200 },
      cell: (row) => texts(name(row), row.note ?? remark()),
      ...(props.personFirst ? { avatar: person } : { icon }),
    },
    { title: "State", width: { min: 120, default: 160 }, cell: (row) => texts(row.state, row.note), icon },
    {
      title: "Place",
      width: { min: 120, default: 160 },
      cell: (row) => texts(row.state, row.note),
      get mark() {
        return marked() ? () => ({ icon: "map-pin" }) : undefined;
      },
    },
    {
      title: "Person",
      width: { min: 120, default: 160 },
      cell: (row) => texts(row.state, row.note),
      avatar: person,
    },
    { title: "Label", width: { min: 120, default: 160 }, cell: (row) => texts(<Chip status="ok">{row.state}</Chip>, row.note), icon },
    { title: "Link", width: { min: 120, default: 160 }, cell: (row) => texts(<a href="#elsewhere">{row.state}</a>, row.note), icon },
  ];
  return (
    <Workspace>
      <Pane label="Entries">
        <Show when={drawing()} keyed>
          <Table
            label="Entries"
            rows={rows()}
            rowKey={(row) => row.id}
            columns={columns}
            virtual={props.virtual ? { lines: 2 } : undefined}
            loading={loading() === undefined ? undefined : { rows: loading(), lines: 2 }}
            open={linked() ? (row) => ({ href: `#${row.id}` }) : undefined}
            phone={(row) => ({
              lines: [row.name, row.note ?? row.state],
              mark: row.lead ? { icon: "map-pin" } : undefined,
              marks: <Chip status="ok">{row.state}</Chip>,
            })}
          />
        </Show>
      </Pane>
    </Workspace>
  );
};
