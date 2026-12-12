import { render } from "solid-js/web";
import { Pane, Section, Table, Workspace } from "../src/v2";

// A table with column widths whose first column drops away in a narrow pane (src/v2/table-drop.browser.test.ts): the
// code of 120 px leaves, the name keeps its 200 px, and the amount, the last column, takes the rest of the row.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

type Order = { code: string; name: string; sum: string };
const orders: Order[] = [
  { code: "AU-1042", name: "Einbauschrank Familie Oswald", sum: "12.480,00 €" },
  { code: "AU-1043", name: "Treppe Haus am Hang", sum: "640,00 €" },
  { code: "AU-1044", name: "Küche Lindqvist", sum: "95,00 €" },
];

const root = document.getElementById("root");
if (!root) throw new Error("table-drop: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Aufträge">
        <Section title="Aufträge" count="3">
          <Table
            label="Aufträge"
            rows={orders}
            columns={[
              { title: "Auftrag", cell: (row) => row.code, width: { fixed: 120 }, drop: true },
              { title: "Name", cell: (row) => row.name, width: { min: 160, default: 200 } },
              { title: "Betrag", cell: (row) => row.sum, align: "end" },
            ]}
          />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
