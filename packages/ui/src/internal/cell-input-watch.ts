/**
 * In development only, for `Table` and `DataTable`: says once for each table and column that a render replaced a cell
 * while a person was typing in it. The input is gone then, and one that saves on blur saves the half-typed value.
 * The tables ask `process.env.NODE_ENV` at every call: the constant that a production build defines leaves the calls
 * and this module out of it. Solid's `DEV` alone would not, but it keeps the watch from running on the server.
 */
const INPUT = 'input, select, textarea, [contenteditable]:not([contenteditable="false"])';

type Place = { column: string; row: unknown };

/** Without a key the table knows a row by its object only; two objects with the same `id` are still one record. */
const sameRecord = (a: unknown, b: unknown) =>
  a === b || (typeof a === "object" && typeof b === "object" && !!a && !!b && "id" in a && "id" in b && a.id === b.id);

/** `keyed`: the rows are told apart by a key, which `holds` then gets as `row`. */
export const watchCellInputs = (component: "Table" | "DataTable", label: () => string | undefined, keyed: () => boolean) => {
  const places = new WeakMap<Element, Place>();
  const warned = new Set<string>();
  let checking: Element | undefined;
  const rowIndex = (cell: Element) => cell.closest("tr")?.sectionRowIndex;
  return {
    /** Notes which column and row an element of the table shows. */
    holds: (cell: unknown, column: string, row: unknown) => {
      if (cell instanceof Element) places.set(cell, { column, row });
    },
    /** Call it before a cell callback runs: the page still shows the old cell, and the focus is still in it. */
    renders: () => {
      const input = document.activeElement;
      // A person who leaves the input has already taken the focus away when its blur saves and the cell renders again.
      if (!input || input === checking || !input.matches(INPUT)) return;
      let cell: Element | null = input;
      while (cell && !places.has(cell)) cell = cell.parentElement;
      const place = cell ? places.get(cell) : undefined;
      const table = cell?.closest("table");
      if (!cell || !place || !table || warned.has(place.column)) return;
      const index = rowIndex(cell);
      checking = input;
      queueMicrotask(() => {
        checking = undefined;
        if (input.isConnected || !table.isConnected) return;
        // Only a cell that shows an input again was replaced. A row that left has no cell here, and a cell whose input
        // the app closed shows none. Without a key a row that stands elsewhere was sorted.
        const replaced = [...table.getElementsByTagName("*")].some((other) => {
          const now = places.get(other);
          if (!now || now.column !== place.column || !other.querySelector(INPUT)) return false;
          return keyed() ? now.row === place.row : rowIndex(other) === index && sameRecord(now.row, place.row);
        });
        if (!replaced) return;
        warned.add(place.column);
        const name = label() ? `${component} "${label()}"` : component;
        console.warn(
          `${name}: the column "${place.column}" rendered again while a person was typing in it, so its input was replaced and a half-typed value is lost or saved. Pass ids as rows, build the columns once, let the cell callback read only whether the input is shown, and let the input read its value itself.`,
        );
      });
    },
  };
};
