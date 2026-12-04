import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Facts, Pane, Table, Workspace } from "../src/v2";

type Article = { id: string; name: string; stock: number; places: number };
declare global {
  interface Window {
    /**
     * `paging`: the rows come in pages of 50 up to 200, without `virtual` unless `virtual` is set too, as a query's pages
     * do. `plain`: neither, in the page itself, which the document scrolls. `jsx`: the row's name is markup (a
     * `<strong>`), not a string. `rows`: the table begins with that many rows (50 without). `removes`: the details hold
     * three buttons of one name ("Remove") in place of "Reorder".
     */
    __expandTableConfig: {
      linked: boolean;
      paging?: boolean;
      virtual?: boolean;
      plain?: boolean;
      jsx?: boolean;
      rows?: number;
      removes?: boolean;
    };
    /** The boxes a page began to observe inside a ResizeObserver delivery. */
    __observedInDelivery: string[];
    __expandTable: {
      opened: (string | undefined)[];
      grow: (count: number) => void;
      places: (id: string, places: number) => void;
      /** How many pages were asked for. */
      loads: () => number;
      /** The row leaves the table. */
      remove: (id: string) => void;
      /** The row stays, without details (`when` turns false). */
      hide: (id: string) => void;
      /** Every row comes again as a new object, as after a refetch. */
      refetch: () => void;
      /** Every row comes again as a new object, and the details' button can no longer be pressed. */
      lock: () => void;
      /** The table loses `expand`. */
      unexpand: () => void;
      /** The table becomes a tree (`tree`), with the same keys. */
      treeify: () => void;
    };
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
  const [rows, setRows] = createSignal<Article[]>(articles(config.rows ?? 50));
  const opened: (string | undefined)[] = [];
  const [expands, setExpands] = createSignal(true);
  const [locked, setLocked] = createSignal(false);
  const [tree, setTree] = createSignal(false);
  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const [loadingMore, setLoadingMore] = createSignal(false);
  let loads = 0;
  const loadMore = async () => {
    loads += 1;
    setLoadingMore(true);
    await new Promise((done) => setTimeout(done, 50));
    setRows(articles(Math.min(200, rows().length + 50)));
    setLoadingMore(false);
  };
  window.__expandTable = {
    opened,
    grow: (count) => setRows(articles(count)),
    places: (id, places) => setRows((all) => all.map((row) => (row.id === id ? { ...row, places } : row))),
    loads: () => loads,
    remove: (id) => setRows((all) => all.filter((row) => row.id !== id)),
    hide: (id) => setHidden((all) => new Set([...all, id])),
    refetch: () => setRows((all) => all.map((row) => ({ ...row }))),
    lock: () => {
      setLocked(true);
      setRows((all) => all.map((row) => ({ ...row })));
    },
    unexpand: () => setExpands(false),
    treeify: () => setTree(true),
  };
  const name = (row: Article) => (config.jsx ? <strong>{row.name}</strong> : row.name);
  const table = () => (
    <Table
      label="Articles"
      rows={rows()}
      rowKey={(row) => row.id}
      virtual={config.plain || (config.paging && !config.virtual) ? undefined : { restoreKey: "expand-rows" }}
      paging={config.paging ? { hasMore: () => rows().length < 200, loadingMore, error: () => null, loadMore } : undefined}
      open={config.linked ? (row) => ({ href: `#${row.id}` }) : undefined}
      tree={tree() ? { children: () => undefined, branch: () => false } : undefined}
      expand={
        expands()
          ? {
              // every tenth article has nothing to show
              when: (row) => !row.id.endsWith("9") && !hidden().has(row.id),
              onOpenChange: (key) => opened.push(key),
              content: (row) => (
                <>
                  <Facts
                    items={Array.from({ length: row.places }, (_, place) => ({
                      label: `Warehouse ${place + 1}`,
                      value: String(row.stock + place),
                    }))}
                  />
                  {/* Facts shows a few warehouses; many more stand for long details, such as a long text */}
                  <div style={{ height: `${Math.max(0, row.places - 9) * 28}px` }} />
                  {config.removes ? (
                    <>
                      <button type="button">Remove</button>
                      <button type="button">Remove</button>
                      <button type="button">Remove</button>
                    </>
                  ) : (
                    <button type="button" disabled={locked()}>
                      Reorder {row.name}
                    </button>
                  )}
                </>
              ),
            }
          : undefined
      }
      columns={[
        { title: "Article", cell: name, width: { min: 120, default: 240 } },
        { title: "Stock", cell: (row) => String(row.stock) },
      ]}
      phone={(row) => ({ lines: [name(row), String(row.stock)] })}
    />
  );
  return config.plain ? (
    table()
  ) : (
    <Workspace>
      <Pane label="Articles">{table()}</Pane>
    </Workspace>
  );
}, root);
