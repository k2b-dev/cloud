import { type Accessor, createEffect, createMemo, createSignal, mergeProps, onCleanup } from "solid-js";
import { type GripOptions, useGrip } from "./behavior/resize";
import { holdsActions, widthOf } from "./cell-action-width";
import type { TableColumn } from "./cell-actions";
import {
  hasSteps,
  LAST_MIN_PX,
  movable,
  moveLine,
  OPEN_WIDTH,
  type SizedColumn,
  sharesRoom,
  tableRules,
  tableWidths,
  type Widths,
  widestWidth,
} from "./table-distribution";
import { type AnyLayoutColumn, type TableLayout, widthRange } from "./table-layout";
import { columnPx, type Width } from "./types";

type Heads = { left: HTMLTableCellElement; right: HTMLTableCellElement };

/** The two columns beside a line. Which one follows it depends on the columns that show now, so the heads say it. */
export type Pair = {
  label: string;
  left: Width;
  right: (head: HTMLTableCellElement) => Width | undefined;
  /** Give both columns a width, or put both back to their defaults (`null`). */
  resize: (left: number | null, right: number | null, heads: Heads) => void;
};

const isHead = (element: Element | null): element is HTMLTableCellElement => element?.matches("th") ?? false;

export function nextHead(left: HTMLTableCellElement) {
  let next = left.nextElementSibling;
  while (next && !next.getClientRects().length) next = next.nextElementSibling;
  return isHead(next) ? next : undefined;
}

/** A line's new widths in a table that keeps them only while it stands. `at` finds the column of a head. */
export function moveColumns(
  columns: readonly SizedColumn[],
  widths: Widths,
  at: (head: HTMLTableCellElement) => SizedColumn | undefined,
  { left, right }: Heads,
  a: number | null,
  b: number | null,
): Widths {
  const first = at(left);
  const second = at(right);
  if (!first || !second) return widths;
  const shown = new Map<string, number>();
  for (const head of left.parentElement?.children ?? []) {
    const column = isHead(head) && head.getClientRects().length ? at(head) : undefined;
    if (column) shown.set(column.id, head.getBoundingClientRect().width);
  }
  const place = left.closest(".k2-table-scroll");
  // a default wider than the table's place would take the line out of sight: it stops where the next column has its least
  if (a === null && first.width && place && columnPx(first.width) > place.clientWidth) {
    const least = leastOf(right, movable(second.width, false) ?? OPEN_WIDTH);
    const start = left.getBoundingClientRect().left - place.getBoundingClientRect().left + place.scrollLeft;
    const min = movable(first.width, false)?.min ?? OPEN_WIDTH.min;
    return moveColumns(columns, widths, at, { left, right }, Math.max(min, place.clientWidth - Math.abs(start) - least), least);
  }
  const changes = new Map([
    [first.id, a],
    [second.id, b],
  ]);
  return moveLine(columns, widths, changes, a === null ? new Map() : shown);
}

/** The least a column takes: the last one keeps room for a button. */
const leastOf = (head: HTMLTableCellElement, width: Width) => {
  const next = nextHead(head);
  return next && !next.matches("[data-row-action], [data-row-menu]") ? width.min : Math.max(LAST_MIN_PX, width.min);
};

/**
 * The columns of a table and their widths. `list` holds the columns of a table without a personal layout, `lead` counts the
 * cells before the first of them, and `reserved` is the room of the cells that are no columns.
 */
export function createTableColumns<T>(
  layout: Accessor<TableLayout<T, AnyLayoutColumn<T>> | undefined>,
  list: Accessor<readonly TableColumn<T>[]>,
  lead: Accessor<number>,
  reserved: Accessor<number>,
  /** The columns whose cells hold two texts, by index, in a table that can stand them beside each other. */
  twoTexts: Accessor<ReadonlySet<number> | undefined>,
) {
  const columns = createMemo(() => {
    const model = layout();
    // every column the person did not hide, also one that shows only where the table is narrow
    return model ? model.columns().filter((column) => model.from(column.id) !== undefined) : list();
  });
  /** The width below which a column leaves, by the rule of its own. A `drop` outside a personal layout has no such rule. */
  const from = (column: TableColumn<T>) => {
    const model = layout();
    if (model) return model.from(column.id ?? "") || undefined;
    // With `below`, the table's own rules show the column again in a narrow pane, so they also take over its `drop`.
    const range = widthRange(column);
    return (range.below === undefined ? column.from : range.from) || undefined;
  };
  /** The width from which a column is gone again (`Column.below`). */
  const below = (column: TableColumn<T>) => {
    const model = layout();
    return model ? model.below(column.id ?? "") : widthRange(column).below;
  };
  const sized = createMemo((): SizedColumn[] => {
    const model = layout();
    const all = columns();
    // an application that names no column gives the free width to the one that opens the row (`free`)
    const named = all.find((column) => column.rest) ?? all.find((column) => column.wrap);
    return all.map((column, index) => ({
      id: (model && column.id) || String(index),
      width: widthOf(column),
      rest: column === named,
      exact: holdsActions(column),
      from: (model ? from(column) : widthRange(column).from) || undefined,
      below: below(column),
    }));
  });
  /** Read only when the widths are: the cells, which say where two texts stand, come after the columns. */
  const filled = () => {
    const at = twoTexts();
    return at?.size ? sized().map((column, index) => (at.has(index) ? { ...column, pair: true } : column)) : sized();
  };
  // The widths the lines gave the columns of a table that keeps none; they last while the table stands.
  const [moved, setMoved] = createSignal<Widths>({});
  const widths = () => {
    const model = layout();
    return model ? (model.value().widths ?? {}) : moved();
  };
  const at = (head: HTMLTableCellElement) => sized()[head.cellIndex - lead()];
  const pairs = createMemo(() => {
    const model = layout();
    const pairs = new Map<number, Pair>();
    const after = new Set<number>();
    const all = sized();
    all.forEach((left, index) => {
      const width = movable(left.width, model !== undefined);
      if (!width) return;
      // A responsive fixed column may leave between two columns that move. Keep the line in the markup, and let the
      // width rule choose whether it shows.
      for (let next = index + 1; next < all.length; next += 1) {
        const right = all[next];
        if (right && movable(right.width, model !== undefined)) {
          after.add(next);
          pairs.set(index, {
            label: columns()[index]?.title ?? "",
            left: width,
            right: (head) => movable(at(head)?.width, layout() !== undefined),
            resize: (a, b, heads) => {
              const right = at(heads.right);
              if (!model) setMoved((widths) => moveColumns(sized(), widths, at, heads, a, b));
              else if (right)
                model.resize(
                  new Map([
                    [left.id, a],
                    [right.id, b],
                  ]),
                  "grip",
                );
            },
          });
        }
        if (!right?.from && !right?.below) break;
      }
    });
    return { pairs, after };
  });
  return {
    columns,
    sized,
    from,
    below,
    /** Whether the widths need rules of their own, because columns leave with the width. */
    ruled: () => layout() !== undefined || hasSteps(sized()),
    /** The room the table asks for by itself, where it measures its own width. */
    shared: () => (sharesRoom(sized()) || twoTexts() ? `${reserved() + widestWidth(sized())}px` : undefined),
    rules: (id: string) => tableRules(id, filled(), widths(), reserved(), layout() !== undefined),
    widths: () => tableWidths(filled(), widths(), reserved()),
    pair: (i: number) => pairs().pairs.get(i),
    after: (i: number) => pairs().after.has(i),
  };
}

/** The line itself reacts to a click or a tap this far to each side of it: 13 px together. */
const LINE_PX = 7;
/** A finger that rests moves this little; it is a tap. */
const REST_PX = 4;

/** Exchange exactly the two rendered widths. A drag previews the pair and commits once, on release. */
export function columnGrip(pair: Accessor<Pair>) {
  let heads: { left: HTMLTableCellElement; right?: HTMLTableCellElement } | undefined;
  // the pair as a press found it: columns that come or go during the drag change neither who moves nor by how much
  let pressed: (Heads & { both: number; now: number; touch: boolean; x: number; moving: boolean }) | undefined;
  let element: HTMLElement | undefined;
  let preview: { col: HTMLTableColElement; px: number }[] = [];
  /**
   * The width of a column while its line moves. The heads of groups with sums lay out the same columns, so each gets it too;
   * on the table it would cost a new style for every cell with each step.
   */
  const draw = (col: HTMLTableColElement, px: number | undefined) => {
    const width = px === undefined ? null : `${px}px`;
    col.style.setProperty("--k2-preview", width);
    const table = col.closest("table");
    if (!table?.hasAttribute("data-sums")) return;
    const index = [...table.querySelectorAll(":scope > colgroup > [data-column]")].indexOf(col);
    for (const head of table.querySelectorAll<HTMLElement>(":scope > tbody > tr[data-group] > td[data-sums]"))
      head.style.setProperty(`--k2-preview-${index}`, width);
  };
  const clear = () => {
    for (const { col } of preview) draw(col, undefined);
    preview = [];
  };
  onCleanup(clear);
  const widthOf = (head: HTMLElement) => head.getBoundingClientRect().width;
  const [now, setNow] = createSignal<number>();
  const options: GripOptions = {
    label: () => pair().label,
    direction: () => 1,
    min: () => pair().left.min,
    reset: () => pair().left.default,
    value: () => now() ?? pair().left.default,
    measure: (grip) => {
      const left = grip.closest("th") ?? undefined;
      if (!left?.getClientRects().length) return;
      const right = nextHead(left);
      heads = { left, right };
      const neighbour = right && pair().right(right);
      if (!right || !neighbour) return;
      const width = Math.round(widthOf(left));
      setNow(width);
      return { now: width, max: Math.floor(widthOf(left) + widthOf(right)) - leastOf(right, neighbour) };
    },
    observe: (grip) => grip.closest("tr")?.children ?? [],
    onPreview: (px) => {
      if (px === undefined) return clear();
      if (!pressed || (pressed.touch && !pressed.moving && Math.abs(px - pressed.now) < REST_PX)) return;
      pressed.moving = true;
      const cols = pressed.left.closest("table")?.querySelectorAll<HTMLTableColElement>(":scope > colgroup > col");
      const a = cols?.[pressed.left.cellIndex];
      const b = cols?.[pressed.right.cellIndex];
      if (!a || !b) return;
      preview = [
        { col: a, px },
        { col: b, px: pressed.both - px },
      ];
      for (const { col, px } of preview) draw(col, px);
    },
    onChange: (px) => {
      const drag = pressed;
      if (drag?.touch && !drag.moving) return;
      const { left, right } = drag ?? heads ?? {};
      if (!left || !right) return;
      const both = drag?.both ?? widthOf(left) + widthOf(right);
      if (px !== (drag?.now ?? Math.round(widthOf(left)))) pair().resize(px, both - px, { left, right });
    },
    onReset: () => {
      if (heads?.right) pair().resize(null, null, { left: heads.left, right: heads.right });
    },
  };
  const grip = useGrip(options);
  // While it is dragged, the line runs down to the end of the table, also while the page scrolls below the pointer.
  createEffect(() => {
    if (grip["data-dragging"] === undefined || !element) return;
    const line = element;
    const table = line.closest("table");
    const reach = () => {
      if (table) line.style.setProperty("--k2-grip-line", `${table.getBoundingClientRect().bottom - line.getBoundingClientRect().top}px`);
    };
    // a long list draws further heads of groups while it scrolls, before this frame is painted
    let frame = 0;
    const scroll = () => {
      reach();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        for (const { col, px } of preview) draw(col, px);
      });
    };
    reach();
    document.addEventListener("scroll", scroll, { capture: true, passive: true });
    onCleanup(() => {
      document.removeEventListener("scroll", scroll, true);
      cancelAnimationFrame(frame);
    });
  });
  // A finger's target is wider than the line, so it covers a part of both headings. Beyond the line itself a tap goes to
  // what lies under it, such as the heading that sorts; a drag from anywhere in the target moves the line.
  const beside = (event: MouseEvent) => {
    const head = element?.closest("th");
    if (!head) return false;
    const { left, right } = head.getBoundingClientRect();
    return Math.abs((pressed?.x ?? event.clientX) - (getComputedStyle(head).direction === "rtl" ? left : right)) > LINE_PX;
  };
  return mergeProps(grip, {
    ref: (line: HTMLElement) => {
      element = line;
      grip.ref(line);
    },
    onPointerDown: (event: PointerEvent) => {
      if (event.button !== 0 || !event.isPrimary || !element || grip["data-dragging"] !== undefined) return;
      pressed = undefined;
      if (options.measure(element) && heads?.right) {
        const { left, right } = heads;
        const width = widthOf(left);
        pressed = {
          left,
          right,
          both: width + widthOf(right),
          now: Math.round(width),
          touch: event.pointerType !== "mouse",
          x: event.clientX,
          moving: false,
        };
      }
      grip.onPointerDown(event);
    },
    onKeyDown: (event: KeyboardEvent) => {
      if (grip["data-dragging"] === undefined) pressed = undefined;
      grip.onKeyDown(event);
    },
    onClick: (event: MouseEvent) => {
      if (!beside(event)) return;
      const head = element?.closest("thead");
      const under = document.elementsFromPoint(event.clientX, event.clientY).find((found) => !found.matches(".k2-cgrip"));
      const target = under?.closest<HTMLElement>("a, button");
      if (target && head?.contains(target)) target.click();
    },
    onDblClick: (event: MouseEvent) => {
      if (!beside(event)) grip.onDblClick(event);
    },
  });
}

export function PairGrip(props: { pair: Pair; index: number }) {
  const grip = columnGrip(() => props.pair);
  return <span class="k2-cgrip" style={{ "--k2-grip-show": `var(--k2-edge-${props.index})` }} {...grip} />;
}
