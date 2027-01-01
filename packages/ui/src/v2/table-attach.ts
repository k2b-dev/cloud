import { moveColumns, type Pair } from "./table-columns";
import { movable, type SizedColumn, tableRules, tableWidths } from "./table-distribution";
import { breakpoint, cookieLayout, persistTableLayout, resizeLayout, type TableLayoutValue } from "./table-layout";
import { layoutWords } from "./table-layout-messages";
import { pageToaster } from "./toast-host";

// A server-only workspace has no Solid table instance. Its columns carry just the sizing inputs.
// All grips in that table edit the same snapshot, including when a cookie write was refused.
const layouts = new WeakMap<HTMLTableElement, TableLayoutValue>();
function initial(table: HTMLTableElement): TableLayoutValue {
  const local = layouts.get(table);
  if (local) return local;
  try {
    const value: unknown = JSON.parse(table.dataset.preferences ?? "{}");
    return cookieLayout(value) ? value : {};
  } catch {
    return {};
  }
}

function column(element: HTMLTableColElement): SizedColumn {
  const data = element.dataset;
  const width = Number(data.default);
  return {
    id: data.column ?? "",
    width: data.min !== undefined ? { min: Number(data.min), default: width } : width ? { fixed: width } : undefined,
    rest: data.rest !== undefined,
    exact: data.exact !== undefined,
    pair: data.pair !== undefined,
    from: breakpoint({ from: Number(data.from) || undefined, drop: data.drop !== undefined }) || undefined,
    below: Number(data.below) || undefined,
  };
}

export function attachedPair(grip: HTMLElement): Pair | undefined {
  const table = grip.closest("table");
  const head = grip.closest("th");
  if (!head || !table) return;
  const personal = table.dataset.layout !== undefined;
  const cols = [...table.querySelectorAll<HTMLTableColElement>(":scope > colgroup > col")];
  const sizes = new Map(cols.filter((el) => el.hasAttribute("data-column")).map((el) => [el, column(el)]));
  const at = (cell?: HTMLTableCellElement) => {
    const col = cell && cols[cell.cellIndex];
    return col && sizes.get(col);
  };
  const left = at(head);
  const limits = movable(left?.width, personal);
  if (!left || !limits) return;
  const key = table.dataset.layout;
  const save = () => {
    if (key && !persistTableLayout(key, initial(table))) {
      pageToaster()?.(layoutWords(document.documentElement.lang).unsaved, { status: "bad", retry: save, keep: true });
    }
  };
  const show = (widths: Readonly<Record<string, number>>) => {
    const columns = [...sizes.values()];
    const reserved = Number(table.dataset.reserved);
    const id = table.dataset.steps;
    if (!id) {
      for (const [name, value] of Object.entries(tableWidths(columns, widths, reserved))) table.style.setProperty(name, value);
      return;
    }
    const sheet = table.parentElement?.querySelector(":scope > style[data-k2-rule]");
    if (sheet) sheet.textContent = tableRules(id, columns, widths, reserved, personal);
  };
  return {
    label: grip.getAttribute("aria-label") ?? "",
    left: limits,
    right: (next) => movable(at(next)?.width, personal),
    resize: (a, b, heads) => {
      const right = at(heads.right);
      if (!right) return;
      const columns = [...sizes.values()];
      const now = initial(table);
      const next = personal
        ? resizeLayout(
            columns,
            now,
            new Map([
              [left.id, a],
              [right.id, b],
            ]),
            "grip",
          )
        : { widths: moveColumns(columns, now.widths ?? {}, at, heads, a, b) };
      if (!next) return;
      layouts.set(table, next);
      show(next.widths ?? {});
      save();
    },
  };
}
