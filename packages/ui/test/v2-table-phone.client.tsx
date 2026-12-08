import { render } from "solid-js/web";
import { Pane, Table, Workspace } from "../src/v2";

// A table of 100 rows with a phone form, as Tools' webhook tester draws its requests (#4942): the island builds it in
// the browser. `__k2Render` is how long that took, so a test can compare it.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Render?: number;
  }
}

const rows = Array.from({ length: 100 }, (_, index) => ({
  id: `r${index}`,
  method: index % 3 ? "POST" : "GET",
  path: `/hooks/orders/${1000 + index}`,
  status: index % 7 ? 200 : 500,
  at: `10:${String(index % 60).padStart(2, "0")}`,
}));

const root = document.getElementById("root");
if (!root) throw new Error("table phone: #root is missing");
const start = performance.now();
render(
  () => (
    <Workspace>
      <Pane label="Anfragen">
        <Table
          label="Anfragen"
          rows={rows}
          rowKey={(row) => row.id}
          columns={[
            { title: "Methode", cell: (row) => row.method },
            { title: "Pfad", cell: (row) => row.path },
            { title: "Status", align: "end", cell: (row) => String(row.status) },
            { title: "Zeit", align: "end", cell: (row) => row.at },
          ]}
          phone={(row) => ({ lines: [`${row.method} ${row.path}`, `${row.status} · ${row.at}`] })}
        />
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Render = performance.now() - start;
window.__k2Mounted = true;
