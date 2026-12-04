import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Facts, Pane, Table, Workspace } from "../src/v2";

type Article = { id: string; name: string; stock: number; places: number };
declare global {
  interface Window {
    __expandTableConfig: { linked: boolean };
    /** The boxes a page began to observe inside a ResizeObserver delivery. */
    __observedInDelivery: string[];
    __expandTable: { opened: (string | undefined)[]; grow: (count: number) => void; places: (id: string, places: number) => void };
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("expand table: #root is missing");
render(() => {
  const config = window.__expandTableConfig;
  const articles = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: `a${index}`,
      name: `Article ${index}`,
      stock: index * 3,
      // the details differ in height: one to four warehouses
      places: (index % 4) + 1,
    }));
  // A virtual table makes every row before it is mounted, as on the server; the test grows it to 10,000 rows after.
  const [rows, setRows] = createSignal<Article[]>(articles(50));
  const opened: (string | undefined)[] = [];
  window.__expandTable = {
    opened,
    grow: (count) => setRows(articles(count)),
    places: (id, places) => setRows((all) => all.map((row) => (row.id === id ? { ...row, places } : row))),
  };
  return (
    <Workspace>
      <Pane label="Articles">
        <Table
          label="Articles"
          rows={rows()}
          rowKey={(row) => row.id}
          virtual={{ restoreKey: "expand-rows" }}
          open={config.linked ? (row) => ({ href: `#${row.id}` }) : undefined}
          expand={{
            // every tenth article has nothing to show
            when: (row) => !row.id.endsWith("9"),
            onOpenChange: (key) => opened.push(key),
            content: (row) => (
              <>
                <Facts
                  items={Array.from({ length: row.places }, (_, place) => ({
                    label: `Warehouse ${place + 1}`,
                    value: String(row.stock + place),
                  }))}
                />
                <button type="button">Reorder {row.name}</button>
              </>
            ),
          }}
          columns={[
            { title: "Article", cell: (row) => row.name, width: { min: 120, default: 240 } },
            { title: "Stock", cell: (row) => String(row.stock) },
          ]}
          phone={(row) => ({ lines: [row.name, String(row.stock)] })}
        />
      </Pane>
    </Workspace>
  );
}, root);
