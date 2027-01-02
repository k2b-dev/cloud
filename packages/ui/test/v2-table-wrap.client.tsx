import { render } from "solid-js/web";
import { Pane, Section, Table, Workspace } from "../src/v2";

// A table with column widths and one column that wraps (src/v2/table-wrap.browser.test.ts): a note far longer than three
// lines, one word wider than the whole column, and a short note. No column is `rest`, so the note takes the rest of the
// row; the columns fit a window of 390 px too.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

type Order = { code: string; note: string; sum: string };
const orders: Order[] = [
  {
    code: "AU-1042",
    note: "Die Küche soll bis Ende Januar fertig sein. Die Arbeitsplatte aus Eiche kommt in zwei Teilen und braucht eine Fuge über der Spüle. Frau Oswald wünscht Griffleisten statt Knöpfen, die Oberschränke bekommen Licht von unten, und der Hochschrank neben dem Fenster muss um vier Zentimeter schmaler werden.",
    sum: "12.480,00 €",
  },
  { code: "AU-1043", note: "Donaudampfschifffahrtsgesellschaftskapitänswitwenrentenversicherung", sum: "640,00 €" },
  { code: "AU-1044", note: "kurz", sum: "95,00 €" },
];

const root = document.getElementById("root");
if (!root) throw new Error("table-wrap: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Aufträge">
        <Section title="Aufträge" count="3">
          <Table
            label="Aufträge"
            rows={orders}
            columns={[
              { title: "Auftrag", cell: (row) => row.code, width: { fixed: 88 } },
              { title: "Notiz", cell: (row) => row.note, width: { min: 120, default: 160 }, wrap: true },
              { title: "Betrag", cell: (row) => row.sum, width: { fixed: 128 }, align: "end" },
            ]}
          />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
