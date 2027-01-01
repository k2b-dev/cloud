import { type Accessor, createEffect, createSignal, onCleanup } from "solid-js";
import { type SizedColumn, shownBelow, stepsOf } from "./table-distribution";
import { columnPx } from "./types";

/** What a column that declares no width counts here. */
const OPEN_PX = 160;
/** So much wider than its columns a table is before it stands two texts of a cell beside each other. */
const ROOM_PX = 80;

/**
 * When a table stands the two texts of its cells (`{ lines: [first, second] }`) beside each other: from the width its
 * columns declare and 80 px more. The table asks its own width, so the server's picture is right too. Widths that people
 * gave columns do not count, so a drag never turns the rows. A column that the width hides does not count either.
 * The look of both forms stands in v2.css ("Two texts of a cell"); this rule only switches its properties, for the whole
 * table at once.
 */
export function pairRules(id: string, columns: readonly SizedColumn[], reserved: number, personal: boolean, marks: boolean) {
  const row = marks ? "var(--k2-h-row-mark)" : "var(--k2-h-row)";
  const beside =
    `.k2-ui .k2-table-scroll>.k2-table[data-pairs="${id}"]{--k2-pair-on:1;--k2-pair:flex;--k2-pair-row:${row};--k2-pair-cell:auto;` +
    `--k2-pair-top:calc((${row} - 21px)/2);--k2-pair-end:0px;--k2-pair-align:baseline;--k2-pair-high:1lh;--k2-pair-clip:clip;` +
    `--k2-pair-most:max-content;--k2-pair-more:0px;--k2-pair-under:none;--k2-pair-words:first baseline;` +
    `--k2-pair-mark:-2px;--k2-pair-strut:"\\200b";--k2-pair-middle:50%}`;
  /** The room the columns ask for that show just under `px` of the pane, or above every step (`Infinity`). */
  const needs = (px: number) =>
    shownBelow(columns, px).reduce((sum, column) => sum + (column.width ? columnPx(column.width) : OPEN_PX), reserved) + ROOM_PX;
  const from = (px: number) => `@container k2-columns (width >= ${px}px){${beside}}`;
  const steps = stepsOf(columns);
  // A column with `below` can leave a narrower pane with columns that ask for more. So the rule for every width, also of
  // a table that no pane holds, takes the most that shows anywhere, and each step holds only between its two numbers.
  const limited = columns.some((column) => column.below !== undefined);
  const most = limited ? Math.max(...[Number.POSITIVE_INFINITY, ...steps].map(needs)) : needs(Number.POSITIVE_INFINITY);
  const step = (query: string, px: number) => `@container ${personal ? "k2-columns" : "k2-pane"} ${query}{${from(needs(px))}}`;
  return (
    from(most) +
    (limited && steps[0] !== undefined ? step(`(width >= ${steps[0]}px)`, Number.POSITIVE_INFINITY) : "") +
    steps
      .map((px, index) => {
        const least = limited ? steps[index + 1] : undefined;
        return step(least === undefined ? `(width < ${px}px)` : `(width < ${px}px) and (width >= ${least}px)`, px);
      })
      .join("")
  );
}

/**
 * Whether the texts stand beside each other now, for the heights a window over the rows counts with; nothing until the
 * table was seen. It reads what the rule above decided, so both always agree.
 */
export function watchPairs(scroller: Accessor<HTMLElement | undefined>, rules: Accessor<string | undefined>) {
  const [beside, setBeside] = createSignal<boolean>();
  createEffect(() => {
    const element = scroller();
    if (!rules() || !element) return;
    const read = () => {
      const table = element.querySelector(":scope > .k2-table");
      // the phone form hides the table, which keeps the heights it was last seen with
      if (table?.getClientRects().length) setBeside(getComputedStyle(table).getPropertyValue("--k2-pair-on").trim() === "1");
    };
    read();
    if (typeof ResizeObserver === "undefined") return;
    // in the next frame, as the window over the rows places itself: rows drawn inside the delivery would change boxes above
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(read);
    });
    observer.observe(element);
    onCleanup(() => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    });
  });
  return beside;
}
