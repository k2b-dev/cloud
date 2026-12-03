import { render } from "solid-js/web";
import { Table } from "../src/v2";

// A table 500 px wide whose first column's default (800) is wider than the table shows: Enter on its grip puts the
// default back only within the table's visible width. The names are invented.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

type Row = { title: string; note: string };
const rows: Row[] = [{ title: "Eichenplatte", note: "Lager A" }];

const root = document.getElementById("root");
if (!root) throw new Error("grip reset: #root is missing");
render(
  () => (
    <div style={{ width: "500px", display: "flex", "flex-direction": "column" }}>
      <Table
        label="Artikel"
        rows={rows}
        columns={[
          { title: "Titel", width: { min: 120, default: 800 }, cell: (row) => row.title },
          { title: "Notiz", cell: (row) => row.note },
        ]}
      />
    </div>
  ),
  root,
);
window.__k2Mounted = true;
