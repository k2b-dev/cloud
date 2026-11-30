import { render } from "solid-js/web";
import { Chip, Pane, Section, Table, Workspace } from "../src/v2";

// Tables whose name column takes the rest of the row (Column rest), so the quiet "Geändert" stays at its width at the
// end: a small table, and a large one with chosen rows (a grid). In a narrow window they keep every width together and
// scroll sideways instead of squeezing.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

type Query = { name: string; state: "ok" | "bad"; changed: string };
const queries: Query[] = [
  { name: "Offene Aufträge nach Kunde", state: "ok", changed: "vor 2 Std." },
  { name: "Lieferungen mit Verspätung in den letzten 30 Tagen", state: "bad", changed: "gestern" },
  { name: "Lagerbestand unter Mindestmenge", state: "ok", changed: "12.11.2026" },
];

const columns = [
  { title: "Name", cell: (row: Query) => row.name, width: { min: 160, default: 200 }, rest: true },
  {
    title: "Zustand",
    cell: (row: Query) => (
      <Chip status={row.state} quiet>
        {row.state === "ok" ? "Läuft" : "Fehler"}
      </Chip>
    ),
    width: { fixed: 120 },
  },
  { title: "Geändert", cell: (row: Query) => row.changed, width: { fixed: 140 }, align: "end" as const },
];

const root = document.getElementById("root");
if (!root) throw new Error("table-rest: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Abfragen">
        <Section title="Abfragen" count="3">
          <Table label="Abfragen" rows={queries} columns={columns} />
        </Section>
        <Section title="Ausgewählt" count="3">
          <Table
            label="Abfragen zum Auswählen"
            rows={queries}
            columns={columns}
            rowKey={(row) => row.name}
            select={{ selected: [queries[1]!.name], onChange: () => {}, all: "Alle Abfragen", row: (row) => row.name }}
          />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
