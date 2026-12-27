import { createMemo, createSelector, createSignal, type JSX, Match, Switch } from "solid-js";
import { render } from "solid-js/web";
import { DataTable, type DataTableColumn, LocaleProvider } from "../src";
import { type Column, Pane, Table, Workspace } from "../src/v2";

/**
 * A price list whose data changes while a person types a price. The unsafe cells read the data in the cell callback;
 * the safe ones read only whether the input is shown, and the input keeps its own draft.
 */
export type PriceList = {
  table: "Table" | "DataTable";
  /** What renders the cells again: a signal the cell callback read, a new `columns` array, or a new row object. */
  cells: "signal" | "columns" | "row" | "safe";
  control?: "input" | "select" | "textarea" | "contenteditable";
  /** The table gets no `rowKey` or `getRowId`. */
  unkeyed?: boolean;
};

type Article = { id: string; name: string; cents: number; stock: number };

declare global {
  interface Window {
    __priceList: PriceList;
    __prices: {
      /** What the inputs saved, such as "a=4". */
      saved: string[];
      /** Somebody takes one of each article from the shelf: every article arrives as a new object. */
      refresh: () => void;
      reverse: () => void;
      remove: (id: string) => void;
      /** The next page: other articles, as many as before. */
      page: () => void;
    };
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("price list: #root is missing");
render(() => {
  const { table, cells, control = "input", unkeyed } = window.__priceList;
  const start: Article[] = [
    { id: "a", name: "Oak shelf", cents: 1900, stock: 3 },
    { id: "b", name: "Coat rack", cents: 2900, stock: 5 },
    { id: "c", name: "Bench", cents: 4800, stock: 2 },
  ];
  const [list, setList] = createSignal(start);
  const byId = createMemo(() => new Map(list().map((article) => [article.id, article])));
  const saved: string[] = [];
  const save = (id: string, text: string) => {
    saved.push(`${id}=${text}`);
    setList((before) => before.map((article) => (article.id === id ? { ...article, cents: Math.round(Number(text) * 100) } : article)));
  };
  window.__prices = {
    saved,
    refresh: () => setList((before) => before.map((article) => ({ ...article, stock: article.stock - 1 }))),
    reverse: () => setList((before) => before.toReversed()),
    remove: (id) => setList((before) => before.filter((article) => article.id !== id)),
    page: () => setList((before) => before.map((article) => ({ ...article, id: `${article.id}2` }))),
  };
  const euros = (cents: number | undefined) => ((cents ?? 0) / 100).toFixed(2);

  const field = (id: string, value: string): JSX.Element => {
    const label = `Price ${id}`;
    return (
      <Switch fallback={<input aria-label={label} value={value} onBlur={(event) => save(id, event.currentTarget.value)} />}>
        <Match when={control === "select"}>
          <select aria-label={label}>
            <option>{value}</option>
          </select>
        </Match>
        <Match when={control === "textarea"}>
          <textarea aria-label={label}>{value}</textarea>
        </Match>
        <Match when={control === "contenteditable"}>
          <div role="textbox" tabindex="0" aria-label={label} contenteditable="true">
            {value}
          </div>
        </Match>
      </Switch>
    );
  };

  const Unsafe = () => {
    const units = createMemo(() => list().reduce((sum, article) => sum + article.stock, 0));
    const stock = () => (cells === "columns" ? `Stock (${units()})` : "Stock");
    const rows = () => (cells === "row" ? list() : start);
    const price = (row: Article) => field(row.id, euros(cells === "signal" ? byId().get(row.id)?.cents : row.cents));
    const columns = createMemo((): Column<Article>[] => [
      { title: "Article", cell: (row) => row.name },
      { title: "Price", cell: price },
      { title: stock(), cell: (row) => String(row.stock) },
    ]);
    const dataColumns = createMemo((): DataTableColumn<Article>[] => [
      { id: "name", header: "Article", value: "name" },
      { id: "price", header: "Price" },
      { id: "stock", header: stock(), value: "stock" },
    ]);
    if (table === "DataTable")
      return (
        <DataTable
          ariaLabel="Prices"
          rows={rows()}
          columns={dataColumns()}
          getRowId={unkeyed ? undefined : (row) => row.id}
          renderCell={({ row, col, value, render }) => (col.id === "price" ? price(row) : render(value))}
        />
      );
    if (unkeyed) return <Table label="Prices" rows={rows()} columns={columns()} />;
    return <Table label="Prices" rows={rows()} columns={columns()} rowKey={(row) => row.id} />;
  };

  const Safe = () => {
    const ids = createMemo(() => list().map((article) => article.id));
    const [editing, setEditing] = createSignal<string>();
    const isEditing = createSelector(editing);
    const PriceInput = (props: { id: string }) => {
      // Read once, so a refresh does not overwrite what the person types.
      const [draft, setDraft] = createSignal(euros(byId().get(props.id)?.cents));
      return (
        <input
          aria-label={`Price ${props.id}`}
          value={draft()}
          onInput={(event) => setDraft(event.currentTarget.value)}
          onBlur={() => {
            save(props.id, draft());
            setEditing(undefined);
          }}
          // Escape closes the input while it still has the focus.
          onKeyDown={(event) => event.key === "Escape" && setEditing(undefined)}
        />
      );
    };
    const price = (id: string) =>
      isEditing(id) ? (
        <PriceInput id={id} />
      ) : (
        <button type="button" aria-label={`Edit ${id}`} onClick={() => setEditing(id)}>
          {euros(byId().get(id)?.cents)}
        </button>
      );
    const columns: Column<string>[] = [
      { title: "Article", cell: (id) => byId().get(id)?.name },
      { title: "Price", cell: price },
      { title: "Stock", cell: (id) => String(byId().get(id)?.stock) },
    ];
    const dataColumns: DataTableColumn<string>[] = [
      { id: "name", header: "Article", value: (id) => byId().get(id)?.name },
      { id: "price", header: "Price" },
      { id: "stock", header: "Stock", value: (id) => byId().get(id)?.stock },
    ];
    return table === "Table" ? (
      <Table label="Prices" rows={ids()} columns={columns} rowKey={(id) => id} />
    ) : (
      <DataTable
        ariaLabel="Prices"
        rows={ids()}
        columns={dataColumns}
        getRowId={(id) => id}
        renderCell={({ row, col, value, render }) => (col.id === "price" ? price(row) : render(value))}
      />
    );
  };

  return (
    <LocaleProvider locale="en">
      <Workspace>
        <Pane label="Price list">
          {cells === "safe" ? <Safe /> : <Unsafe />}
          <button type="button">Elsewhere</button>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
}, root);
