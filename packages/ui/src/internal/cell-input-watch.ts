/**
 * In development only, for `Table` and `DataTable`: says once for each table and column that a render replaced a cell
 * while a person was typing in it. The input is gone then, and one that saves on blur saves the half-typed value.
 * The tables ask `process.env.NODE_ENV` at every call: the constant that a production build defines leaves the calls
 * and this module out of it. Solid's `DEV` alone would not, but it keeps the watch from running on the server.
 */
const INPUT = 'input, select, textarea, [contenteditable]:not([contenteditable="false"])';

type Place = {
  /** The table's props: one object for as long as the table stands. */
  table: object;
  name: "Table" | "DataTable";
  label: string | undefined;
  column: string;
  /** The rows are told apart by a key, and `row` is that key. */
  keyed: boolean;
  row: unknown;
};

const places = new WeakMap<Element, Place>();
const warned = new WeakMap<object, Set<string>>();
let checking: Element | undefined;

/** Without a key the table knows a row by its object only; two objects with the same `id` are still one record. */
const sameRecord = (a: unknown, b: unknown) =>
  a === b || (typeof a === "object" && typeof b === "object" && !!a && !!b && "id" in a && "id" in b && a.id === b.id);
const rowIndex = (cell: Element) => cell.closest("tr")?.sectionRowIndex;

/** Notes which column and row an element of a table shows. */
export const holdsCell = (cell: unknown, place: Place) => {
  if (cell instanceof Element) places.set(cell, place);
};

/** Call it before a cell callback runs: the page still shows the old cell, and the focus is still in it. */
export const cellRenders = () => {
  const input = document.activeElement;
  // A person who leaves the input has already taken the focus away when its blur saves and the cell renders again.
  if (!input || input === checking || !input.matches(INPUT)) return;
  let cell: Element | null = input;
  while (cell && !places.has(cell)) cell = cell.parentElement;
  const place = cell ? places.get(cell) : undefined;
  const table = cell?.closest("table");
  if (!cell || !place || !table || warned.get(place.table)?.has(place.column)) return;
  const index = rowIndex(cell);
  checking = input;
  queueMicrotask(() => {
    checking = undefined;
    if (input.isConnected || !table.isConnected) return;
    // Only a cell that shows an input again was replaced. A row that left has no cell here, and a cell whose input
    // the app closed shows none. Without a key a row that stands elsewhere was sorted.
    const replaced = [...table.getElementsByTagName("*")].some((other) => {
      const now = places.get(other);
      if (now?.table !== place.table || now.column !== place.column || !other.querySelector(INPUT)) return false;
      return place.keyed ? now.row === place.row : rowIndex(other) === index && sameRecord(now.row, place.row);
    });
    if (!replaced) return;
    warned.set(place.table, (warned.get(place.table) ?? new Set()).add(place.column));
    const name = place.label ? `${place.name} "${place.label}"` : place.name;
    console.warn(
      `${name}: the column "${place.column}" rendered again while a person was typing in it, so its input was replaced and a half-typed value is lost or saved. Pass ids as rows, build the columns once, let the cell callback read only whether the input is shown, and let the input read its value itself.`,
    );
  });
};
