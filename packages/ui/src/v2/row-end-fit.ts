import { measureRowEnds } from "./fold-measure";

/**
 * A row's end beside its words or on a line of its own under them (`data-end-under`), as `measureRowEnds` finds: one
 * observer for every live row with an end, so a list of many rows is read in one pass per frame. A row marks itself
 * alive (`k2Alive`), so the page's script (fold-prepaint.ts), which folded it before the first paint, leaves it.
 */

let sizes: ResizeObserver | undefined;
const waiting = new Set<HTMLElement>();
let queued = false;

const fit = () => {
  queued = false;
  const rows = [...waiting].filter((row) => row.isConnected);
  waiting.clear();
  measureRowEnds(rows).forEach((fits, index) => rows[index]?.toggleAttribute("data-end-under", !fits));
};

const later = (row: HTMLElement) => {
  waiting.add(row);
  if (queued) return;
  queued = true;
  requestAnimationFrame(fit);
};

/**
 * Places the row's end in the coming frame, before its first paint, with every row that mounts with it (a list of
 * many rows lays out once), and again on every new width of the row or its end; returns the stop.
 */
export const watchRowEnd = (row: HTMLElement): (() => void) => {
  Object.assign(row, { k2Alive: true });
  if (typeof ResizeObserver !== "function") {
    row.toggleAttribute("data-end-under", !measureRowEnds([row])[0]);
    return () => {};
  }
  later(row);
  sizes ??= new ResizeObserver((changes) => {
    for (const { target } of changes) {
      const row = target.closest<HTMLElement>(".k2-row");
      if (row) later(row);
    }
  });
  const end = row.querySelector(":scope > .k2-row-end");
  sizes.observe(row);
  if (end) sizes.observe(end);
  void document.fonts?.ready.then(() => row.isConnected && later(row));
  return () => {
    sizes?.unobserve(row);
    if (end) sizes?.unobserve(end);
    waiting.delete(row);
  };
};
