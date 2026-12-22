import { nextHead, type Pair } from "./table-columns";
import { type SizedColumn, tableRules } from "./table-distribution";
import { cookieLayout, persistTableLayout, resizeLayout, type TableLayoutValue } from "./table-layout";
import { layoutWords } from "./table-layout-messages";
import { pageToaster } from "./toast-host";
import { draggable } from "./types";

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
    from: Number(data.from) || undefined,
  };
}

export function attachedPair(grip: HTMLElement): Pair | undefined {
  const table = grip.closest("table");
  const head = grip.closest("th");
  const sheet = table?.parentElement?.querySelector(":scope > style[data-k2-rule]");
  const id = table?.dataset.steps;
  if (!head || !table || !id || !(sheet instanceof HTMLStyleElement)) return;
  const cols = [...table.querySelectorAll<HTMLTableColElement>(":scope > colgroup > col")];
  const sizes = new Map(cols.filter((el) => el.hasAttribute("data-column")).map((el) => [el, column(el)]));
  const at = (cell?: HTMLTableCellElement) => {
    const col = cell && cols[cell.cellIndex];
    return col && sizes.get(col);
  };
  const left = at(head);
  if (!left || !draggable(left.width)) return;
  const key = table.dataset.layout;
  const save = () => {
    if (key && !persistTableLayout(key, initial(table))) {
      pageToaster()?.(layoutWords(document.documentElement.lang).unsaved, { status: "bad", retry: save, keep: true });
    }
  };
  return {
    label: grip.getAttribute("aria-label") ?? "",
    left: left.width,
    get right() {
      const width = at(nextHead(head))?.width;
      return draggable(width) ? width : undefined;
    },
    resize: (a, b) => {
      const right = at(nextHead(head));
      if (!right || !draggable(right.width)) return;
      const columns = [...sizes.values()];
      const next = resizeLayout(
        columns,
        initial(table),
        new Map([
          [left.id, a],
          [right.id, b],
        ]),
        "grip",
      );
      if (!next) return;
      layouts.set(table, next);
      sheet.textContent = tableRules(id, columns, next.widths ?? {}, Number(table.dataset.reserved));
      save();
    },
  };
}
