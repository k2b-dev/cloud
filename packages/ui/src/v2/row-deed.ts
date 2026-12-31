/**
 * A row's deed beside its amount leaves the name a narrow column in a narrow list. Where less than 160 px would stay
 * for the name, the deed goes below the text (`data-deed-below`, v2.css). CSS cannot say this: how much the name gets
 * depends on how wide the amount and the deed are.
 */

/**
 * Says where the row's deed stands. It measures the name with the deed beside it, whatever place the deed has now, so
 * a row at the border never goes back and forth. It names nothing outside its body: the server sends its text to the
 * page's script (fold-prepaint.ts), which places the deeds before the first paint.
 */
export function measureRowDeed(row: HTMLElement): void {
  const name = row.querySelector<HTMLElement>(":scope > .k2-row-l1");
  const around = row.parentElement;
  if (!name || !around || row.offsetWidth === 0) return;
  // the box around keeps its height while the row stands the other way, so no scroll offset is pulled back
  const height = around.style.minHeight;
  around.style.minHeight = `${around.offsetHeight}px`;
  row.removeAttribute("data-deed-below");
  // the computed width is that of the layout, also while an overlay scales in
  row.toggleAttribute("data-deed-below", parseFloat(getComputedStyle(name).width) < 160);
  around.style.minHeight = height;
}

/** A list with fixed slots (virtual-list.tsx) hears that a row's height changed. */
const place = (row: HTMLElement) => {
  const below = row.hasAttribute("data-deed-below");
  measureRowDeed(row);
  if (below !== row.hasAttribute("data-deed-below")) row.dispatchEvent(new Event("k2-row-height", { bubbles: true }));
};

const watched = new WeakMap<Element, HTMLElement>();
let sizes: ResizeObserver | undefined;

/**
 * Keeps a row's deed in its place while the row, its amount, its marks or its deed change their size. Returns the way
 * to stop. `k2Alive` tells the page's script that the row watches itself now.
 */
export const watchRowDeed = (row: HTMLElement): (() => void) => {
  Object.assign(row, { k2Alive: true });
  if (typeof ResizeObserver !== "function") return () => {};
  sizes ??= new ResizeObserver((changes) => {
    const rows = new Set(changes.map(({ target }) => watched.get(target)));
    // in the next frame: the row's new height inside this delivery would stay undelivered
    requestAnimationFrame(() => {
      for (const row of rows) if (row) place(row);
    });
  });
  const observer = sizes;
  const parts = [row, ...row.querySelectorAll<HTMLElement>(":scope > :is(.k2-row-time, .k2-row-end, .k2-row-marks)")];
  for (const part of parts) {
    watched.set(part, row);
    observer.observe(part);
  }
  place(row);
  return () => {
    for (const part of parts) observer.unobserve(part);
  };
};
