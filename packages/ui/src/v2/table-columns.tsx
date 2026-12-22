import { type Accessor, createMemo, createSignal, onCleanup } from "solid-js";
import { type GripOptions, useGrip } from "./behavior/resize";
import type { Column } from "./content";
import { tableRules } from "./table-distribution";
import type { TableLayout } from "./table-layout";
import { draggable, type Width } from "./types";

export type Pair = { left: Width; right: Width | undefined; label: string; resize: (left: number | null, right: number | null) => void };

export function createTableColumns<T>(layout: Accessor<TableLayout<T> | undefined>) {
  const columns = createMemo(() => {
    const model = layout();
    return model?.columns().filter((column) => model.visible(column, Infinity)) ?? [];
  });
  const from = (column: Column<T>) => {
    const model = layout();
    return model ? model.from(column.id ?? "") || undefined : column.from;
  };
  const declared = createMemo(() =>
    columns().map((column) => ({
      id: column.id,
      width: column.width,
      rest: column.rest,
      from: from(column),
    })),
  );
  const rules = (id: string, reserved: number) => tableRules(id, declared(), layout()?.value().widths ?? {}, reserved);
  const pairs = createMemo(() => {
    const model = layout();
    const pairs = new Map<number, Pair>();
    const after = new Set<number>();
    let count = 0;
    let previous = -1;
    const list = columns();
    if (model)
      list.forEach((right, index) => {
        if (!model.visible(right)) return;
        const left = list[previous];
        // A responsive fixed column may disappear between two movable columns.
        // Keep the edge in server markup and let the width rule choose whether it is visible.
        if (left && draggable(left.width) && (draggable(right.width) || (model.space() === undefined && from(right)))) {
          pairs.set(previous, {
            left: left.width,
            right: draggable(right.width) ? right.width : undefined,
            label: left.title,
            resize: (a, b) =>
              model.resize(
                new Map([
                  [left.id, a],
                  [right.id, b],
                ]),
                "grip",
              ),
          });
          if (draggable(right.width)) after.add(index);
        }
        previous = index;
        count++;
      });
    return { pairs, after, count };
  });
  return {
    columns,
    from,
    rules,
    pair: (i: number) => pairs().pairs.get(i),
    after: (i: number) => pairs().after.has(i),
    count: () => pairs().count,
  };
}

export function PairGrip(props: { pair: Pair; index: number }) {
  const grip = useGrip(pairOptions(() => props.pair));
  return <span class="k2-cgrip" data-pair="" style={{ display: `var(--k2-edge-${props.index})` }} {...grip} />;
}

export function nextHead(left: HTMLTableCellElement) {
  let next = left.nextElementSibling;
  while (next && !next.getClientRects().length) next = next.nextElementSibling;
  return next instanceof HTMLTableCellElement ? next : undefined;
}

/** Exchange exactly the two rendered widths. A drag previews the pair and commits once, on release. */
export function pairOptions(pair: Accessor<Pair>): GripOptions {
  let left: HTMLTableCellElement | undefined;
  let right: HTMLTableCellElement | undefined;
  let preview: HTMLTableColElement[] = [];
  const clear = () => {
    for (const col of preview) col.style.removeProperty("--k2-preview");
    preview = [];
  };
  onCleanup(clear);
  const total = () => Math.round((left?.getBoundingClientRect().width ?? 0) + (right?.getBoundingClientRect().width ?? 0));
  const [now, setNow] = createSignal<number>();
  return {
    label: () => pair().label,
    direction: () => 1,
    min: () => pair().left.min,
    reset: () => pair().left.default,
    value: () => now() ?? pair().left.default,
    measure: (element) => {
      left = element.closest("th") ?? undefined;
      if (!left || !left.getClientRects().length) return;
      right = nextHead(left);
      const neighbour = pair().right;
      if (!right || !neighbour) return;
      const width = Math.round(left.getBoundingClientRect().width);
      setNow(width);
      return { now: width, max: total() - neighbour.min };
    },
    observe: (element) => element.closest("tr")?.children ?? [],
    onPreview: (px) => {
      if (px === undefined) return clear();
      const cols = left?.closest("table")?.querySelector("colgroup")?.children;
      if (!cols || !left || !right) return;
      const a = cols[left.cellIndex];
      const b = cols[right.cellIndex];
      if (!(a instanceof HTMLTableColElement) || !(b instanceof HTMLTableColElement)) return;
      const both = total();
      preview = [a, b];
      a.style.setProperty("--k2-preview", `${px}px`);
      b.style.setProperty("--k2-preview", `${both - px}px`);
    },
    onChange: (px) => {
      if (left && px !== Math.round(left.getBoundingClientRect().width)) pair().resize(px, total() - px);
    },
    onReset: () => pair().resize(null, null),
  };
}
