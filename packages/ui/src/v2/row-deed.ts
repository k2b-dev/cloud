/**
 * A row's deed beside its amount leaves the name a narrow column in a narrow list. Where less than 160 px would stay
 * for the name, the deed goes below the text (`data-deed-below`, v2.css). CSS cannot say this: how much the name gets
 * depends on how wide the amount and the deed are.
 */

/**
 * Says where the deeds of these rows stand. It measures each name with the deed beside it, whatever place the deed has
 * now, so a row at the border never goes back and forth. It reads all rows, then changes all, then reads again and
 * writes: one row after the other would lay out the whole list once per row. It names nothing outside its body: the
 * server sends its text to the page's script (fold-prepaint.ts), which places the deeds before the first paint.
 */
export function measureRowDeeds(rows: readonly HTMLElement[]): void {
  const found: { row: HTMLElement; name: HTMLElement; around: HTMLElement }[] = [];
  for (const row of rows) {
    const name = row.querySelector<HTMLElement>(":scope > .k2-row-l1");
    const around = row.parentElement;
    if (name && around && row.offsetWidth !== 0) found.push({ row, name, around });
  }
  // the boxes around keep their height while the rows stand the other way, so no scroll offset is pulled back
  const boxes = new Map(found.map(({ around }) => [around, { height: around.offsetHeight, kept: around.style.minHeight }]));
  for (const [around, { height }] of boxes) around.style.minHeight = `${height}px`;
  for (const { row } of found) row.removeAttribute("data-deed-below");
  // the computed width is that of the layout, also while an overlay scales in
  const narrow = found.map((one) => ({ row: one.row, below: parseFloat(getComputedStyle(one.name).width) < 160 }));
  for (const { row, below } of narrow) row.toggleAttribute("data-deed-below", below);
  for (const [around, { kept }] of boxes) around.style.minHeight = kept;
}

const live = new WeakSet<HTMLElement>();

/** Places the rows that still watch themselves. A list with fixed slots (virtual-list.tsx) hears of a new height. */
const place = (rows: Iterable<HTMLElement>) => {
  const all = [...rows].filter((row) => live.has(row)).map((row) => ({ row, below: row.hasAttribute("data-deed-below") }));
  measureRowDeeds(all.map(({ row }) => row));
  for (const { row, below } of all)
    if (below !== row.hasAttribute("data-deed-below")) row.dispatchEvent(new Event("k2-row-height", { bubbles: true }));
};

// The rows that mount together are placed together, before the page is painted again.
let mounted: Set<HTMLElement> | undefined;
const placeSoon = (row: HTMLElement) => {
  if (!mounted) {
    const rows = new Set<HTMLElement>();
    mounted = rows;
    queueMicrotask(() => {
      mounted = undefined;
      place(rows);
    });
  }
  mounted.add(row);
};

const watched = new WeakMap<Element, HTMLElement>();
let sizes: ResizeObserver | undefined;

/**
 * Keeps a row's deed in its place while the row, its name, its amount, its marks or its deed change their size. Returns
 * the way to stop. `k2Alive` tells the page's script that the row watches itself now.
 */
export const watchRowDeed = (row: HTMLElement): (() => void) => {
  Object.assign(row, { k2Alive: true });
  if (typeof ResizeObserver !== "function") return () => {};
  sizes ??= new ResizeObserver((changes) => {
    const rows = new Set<HTMLElement>();
    for (const { target } of changes) {
      const row = watched.get(target);
      if (row) rows.add(row);
    }
    // in the next frame: a row's new height inside this delivery would stay undelivered
    requestAnimationFrame(() => place(rows));
  });
  const observer = sizes;
  // The name's width also changes with what stands beside it without a size of its own here, such as the room a list
  // keeps for the lead of its other rows.
  const parts = [row, ...row.querySelectorAll<HTMLElement>(":scope > :is(.k2-row-l1, .k2-row-time, .k2-row-end, .k2-row-marks)")];
  for (const part of parts) {
    watched.set(part, row);
    observer.observe(part);
  }
  live.add(row);
  placeSoon(row);
  return () => {
    live.delete(row);
    for (const part of parts) observer.unobserve(part);
  };
};
