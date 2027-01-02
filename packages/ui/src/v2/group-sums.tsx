import { createMemo, For, type JSX, children as resolveChildren, Show } from "solid-js";
import { linkAlone } from "./link-alone";
import { free, type SizedColumn, shownBelow, stepsOf } from "./table-distribution";
import type { TableGroup } from "./table-group";
import { tipText } from "./tips";

/** A column as the head of a group sees it: its width, and the sum that stands below it. */
export type SumColumn = { id?: string; title: string; align?: "start" | "end"; drop?: boolean };

/** The ids of the columns for which this group gives a sum. An empty text is none, as in a cell. */
export const sumIds = (group: TableGroup) =>
  Object.entries(group.sums ?? {}).flatMap(([id, sum]) => (sum === undefined || sum === "" ? [] : [id]));

const width = (index: number) => `var(--k2-preview-${index}, var(--k2-col-${index}, auto))`;

/**
 * What the heads of groups need to know of the columns that show at a width, as properties of each head: whether the sum of
 * a column shows, and where that column starts, which is where the name of a group ends. The names of the columns' own
 * widths stand in it, so a line that moves needs no new rule. `summed` holds the places of the columns with a sum,
 * `start` and `end` the room of the cells before and after the columns. `held`: the first column stays while the others
 * scroll sideways and go under it.
 */
export function sumRules(
  id: string,
  columns: readonly SizedColumn[],
  summed: ReadonlySet<number>,
  start: number,
  end: number,
  personal: boolean,
  held: boolean,
) {
  const all = columns.map((column, index) => ({ ...column, index }));
  const rule = (visible: typeof all) => {
    const taking = visible.indexOf(free(visible) ?? visible[0]!);
    // the first column with text holds the names of the groups, so a sum below it gives way
    const name = visible.findIndex((column) => !column.exact);
    const sum = (list: typeof all, px: number) => list.reduce((text, one) => `${text} + ${width(one.index)}`, `${px}px`);
    // where a column starts, counted from the side without the column that takes the free width
    const startOf = (at: number) => `calc(${taking < at ? `100% - (${sum(visible.slice(at), end)})` : sum(visible.slice(0, at), start)})`;
    const properties = all.flatMap((column) => {
      const { index, from, below } = column;
      const at = visible.indexOf(column);
      const place = from || below !== undefined ? [`--k2-sum-cell-${index}:${at < 0 ? "none" : "table-cell"}`] : [];
      if (!summed.has(index)) return place;
      if (name < 0 || at <= name) return [...place, `--k2-sum-${index}:none;--k2-sum-on-${index}:initial;--k2-sum-at-${index}:initial`];
      return [...place, `--k2-sum-${index}:block;--k2-sum-on-${index}: ;--k2-sum-at-${index}:${startOf(at)}`];
    });
    if (held) properties.push(`--k2-sum-held:${visible[0]?.index === 0 && visible.length > 1 ? startOf(1) : `${start}px`}`);
    return `.k2-ui .k2-table[data-sums="${id}"]>tbody>tr>td[data-sums]{${properties.join(";")}}`;
  };
  return (
    rule(shownBelow(all, Number.POSITIVE_INFINITY)) +
    stepsOf(all)
      .map((px) => `@container ${personal ? "k2-columns" : "k2-pane"} (width < ${px}px){${rule(shownBelow(all, px))}}`)
      .join("")
  );
}

/** Where the name of this group ends, and whether one of its sums shows (empty then, else unset): its one text gives way. */
export const sumPlace = (group: TableGroup, columns: readonly SumColumn[]) => {
  const ids = new Set(sumIds(group));
  const places = columns.flatMap(({ id }, index) => (id !== undefined && ids.has(id) ? [index] : []));
  if (!places.length) return undefined;
  return {
    "--k2-group-room": `min(100%, ${places.map((index) => `var(--k2-sum-at-${index}, 100%)`).join(", ")})`,
    "--k2-group-summed": places.reduceRight((rest, index) => `var(--k2-sum-on-${index}${rest && `, ${rest}`})`, ""),
  };
};

const drawn = (sum: string | (() => JSX.Element) | undefined) => (typeof sum === "function" ? sum() : sum);

/** The room of the cells beside the columns. */
const Beside = (props: { widths: readonly number[] }) => <For each={props.widths}>{(px) => <span style={{ width: `${px}px` }} />}</For>;

/**
 * The sums of a group, each below the figures of its column. The layer lies over the head of the group and is laid out by
 * the browser as the table itself is, from the same widths, so it follows a line that moves without a script. Assistive
 * technology reads the head as one cell, so each sum says the name of its column.
 */
export function GroupSums(props: {
  group: TableGroup;
  columns: readonly SumColumn[];
  /** The widths of the cells before and after the columns. */
  before: readonly number[];
  after: readonly number[];
  held: boolean;
}): JSX.Element {
  const ids = createMemo(() => new Set(sumIds(props.group)));
  return (
    <span class="k2-group-sums" data-held={props.held ? "" : undefined} inert={props.held}>
      {/* a table box of its own: beside the cells in it stands nothing that could split their row */}
      <span class="k2-group-sums-cells">
        <Beside widths={props.before} />
        <For each={props.columns}>
          {(column, index) => {
            const summed = () => (column.id !== undefined && ids().has(column.id) ? column.id : undefined);
            return (
              <span
                data-align={column.align}
                style={{
                  width: width(index()),
                  display: `var(--k2-sum-cell-${index()}, table-cell)`,
                  // the cell lies over the name only where its sum shows
                  "--k2-sum-on": summed() === undefined ? undefined : `var(--k2-sum-on-${index()})`,
                }}
              >
                <Show when={summed()}>
                  {(id) => {
                    const sum = resolveChildren(() => drawn(props.group.sums?.[id()]));
                    return (
                      <span
                        class="k2-group-sum"
                        data-k2-tip={tipText()}
                        data-link-alone={linkAlone(sum())}
                        style={{ display: `var(--k2-sum-${index()}, none)` }}
                      >
                        <span class="k2-hidden-text">{column.title}: </span>
                        {sum()}
                        <Show when={props.held}>
                          <span class="k2-skel" data-over="" aria-hidden="true" />
                        </Show>
                      </span>
                    );
                  }}
                </Show>
              </span>
            );
          }}
        </For>
        <Beside widths={props.after} />
      </span>
    </span>
  );
}
