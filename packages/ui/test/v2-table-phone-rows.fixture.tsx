import { createSignal } from "solid-js";
import { Pane, Table, Workspace } from "../src/v2";
import type { RowsHandle, VirtualPaging } from "../src/v2/behavior/virtual";

/**
 * A long windowed table in its phone form whose rows need more than two lines (src/v2/table-phone-rows.browser.test.ts):
 * 1000 orders with names and notes of different length. `height` is `virtual.phoneRowHeight`, `group` stands them under
 * their days, `select` lets a press choose a row, `expand` unfolds one and `pages` loads them 100 at a time.
 */
export type PhoneRows = {
  height?: number | "auto";
  group?: boolean;
  select?: boolean;
  expand?: boolean;
  pages?: boolean;
};

declare global {
  interface Window {
    __phoneRows?: {
      /** Placeholders take the place of the rows, or the rows theirs. */
      loading: (on: boolean) => void;
      /** The orders before this one go, or all come back. */
      without: (count: number) => void;
      /** The orders after this one go. */
      until: (count: number) => void;
      reveal: (rowKey: string) => void;
      /** Lets a page that waits come. */
      page: () => void;
    };
    /** Pages wait for `__phoneRows.page()`. */
    __phoneRowsHeld?: boolean;
  }
}

const names = [
  "Falk & Söhne",
  "Galerie Spree, Abteilung für Leihgaben und Ausstellungen",
  "Lena Weber",
  "Haus am Park, Verwaltung der Gästezimmer im Seitenflügel",
  "Jonas Roth",
];
const notes = [
  "Zwei Stühle, abgeholt",
  "Vier Leuchten für das Treppenhaus, bitte vor 9 Uhr am Hintereingang klingeln",
  "Ein Schrank",
  "Kommode mit losem Griff, Ersatzteil liegt bei; die Kundin ruft an, sobald der Flur gestrichen ist und die Leiter weg ist",
  "Ein Teppich, 3 × 4 m, eingerollt an der Wand im Lager Süd",
  "Regal",
  "Tisch und sechs Stühle, der Tisch steht noch beim Schreiner in der Hofeinfahrt",
];
const orders = Array.from({ length: 1000 }, (_, index) => ({
  key: `A-${index + 1}`,
  name: `${index + 1} · ${names[(index * 3) % names.length]}`,
  note: notes[(index * 5 + Math.floor(index / 9)) % notes.length]!,
  amount: `${((index * 37) % 900) + 20} €`,
  day: `${28 - Math.floor(index / 40)}. November`,
}));

export const Fixture = (props: PhoneRows) => {
  const [loading, setLoading] = createSignal(false);
  const [without, setWithout] = createSignal(0);
  const [until, setUntil] = createSignal(orders.length);
  const [loaded, setLoaded] = createSignal(100);
  const [selected, setSelected] = createSignal<readonly string[]>([]);
  const [busy, setBusy] = createSignal(false);
  const rows = () => orders.slice(without(), props.pages ? loaded() : until());
  let handle: RowsHandle | undefined;
  let come: (() => void) | undefined;
  const paging: VirtualPaging = {
    hasMore: () => loaded() < orders.length,
    loadingMore: busy,
    error: () => null,
    loadMore: async () => {
      setBusy(true);
      await new Promise<void>((done) => {
        if (window.__phoneRowsHeld) come = done;
        else setTimeout(done, 5);
      });
      setLoaded((count) => count + 100);
      setBusy(false);
    },
  };
  if (typeof window !== "undefined")
    window.__phoneRows = {
      loading: setLoading,
      without: setWithout,
      until: setUntil,
      reveal: (rowKey) => handle?.reveal(rowKey),
      page: () => come?.(),
    };
  return (
    <Workspace>
      <Pane label="Aufträge">
        <Table
          ref={(next) => {
            handle = next;
          }}
          label="Aufträge"
          rows={rows()}
          rowKey={(row) => row.key}
          virtual={{ restoreKey: "phone-rows", phoneRowHeight: props.height }}
          paging={props.pages ? paging : undefined}
          loading={loading() ? { rows: rows().length } : false}
          group={props.group ? (row) => ({ key: row.day, head: () => row.day, count: "40" }) : undefined}
          select={
            props.select
              ? { mode: "row", selected: selected(), onChange: setSelected, all: "Alle Aufträge", row: (row) => row.name }
              : undefined
          }
          expand={props.expand ? { content: (row) => <p style={{ margin: "0", height: "150px" }}>{row.note}</p> } : undefined}
          open={props.select || props.expand ? undefined : (row) => ({ href: `#${row.key}` })}
          columns={[
            { title: "Auftrag", cell: (row) => row.name, rest: true },
            { title: "Notiz", cell: (row) => row.note },
            { title: "Betrag", cell: (row) => row.amount, align: "end" },
          ]}
          phone={(row) => ({ lines: [row.name, row.note], time: row.amount })}
        />
      </Pane>
    </Workspace>
  );
};
