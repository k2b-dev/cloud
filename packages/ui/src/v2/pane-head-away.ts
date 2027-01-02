/**
 * A record's head over a large table on the phone (`RecordHead` as a pane's head, a `Table virtual` or `Table sticky`
 * in its column): the head, its tabs, the pane's status and its way back scroll away with the rows, pixel for pixel, as
 * if they stood first in the rows' scroller; scrolled back, they come back. The rows get the whole screen.
 *
 * Nothing moves but what scrolls: the column reaches up under the head by as much as stands above it
 * (`--k2-away-stack`) and its scroller (the table, or the column for the phone's list) starts that far down, so every
 * row stands where it stood. As the rows scroll by `by`, what stands above goes up by `by` (`--k2-away`), down to
 * nothing, and so does content that stands above the table in the column (pane-table-share.ts). The server draws the
 * page as it was; this module measures what stands above the column and marks the pane (`data-head-away`). On a wide
 * screen `pane-head-shrink.ts` takes over.
 */

const phoneQuery = "(max-width: 1023.98px)";
const names = ["--k2-away-stack", "--k2-away"];

/** The element scrolls its rows itself. */
export const scrollsItself = (element: HTMLElement) => {
  const { display, overflowY } = getComputedStyle(element);
  return display !== "none" && /^(auto|scroll)$/.test(overflowY);
};

/**
 * `leads`: the head goes with the table that scrolls itself (pane-table-share.ts). Otherwise it goes with the column, all
 * of whose content starts that far down.
 */
export const watchHeadAway = (pane: HTMLElement, rows: HTMLElement, leads: boolean): (() => void) => {
  const column = pane.querySelector<HTMLElement>(":scope > .k2-scroll");
  // a phone's sheet keeps its head with its grip and its way back, which close it
  if (!column || pane.hasAttribute("data-head-away") || pane.getAttribute("data-phone") === "sheet") return () => {};
  const phone = matchMedia(phoneQuery);
  /** What scrolls the rows: the table, or the column that holds the phone's list. */
  let scroller: HTMLElement | undefined;
  /** How much stands above the column. */
  let stack = 0;
  let shown = Number.NaN;
  const clear = () => {
    for (const name of names) pane.style.removeProperty(name);
    pane.removeAttribute("data-head-away");
    scroller = undefined;
    stack = 0;
    shown = Number.NaN;
  };
  const follow = () => {
    if (!scroller) return;
    // above the top (a bounce) it goes down with the rows, as it would in their scroller
    const by = Math.min(scroller.scrollTop, stack);
    if (by === shown) return;
    shown = by;
    pane.style.setProperty("--k2-away", `${by}px`);
  };
  // Any time: the column reaches up by `stack` already (its top is that much higher than without the module), and the
  // rows stand where they stand whatever `stack` is, since their scroller starts that much further down.
  const measure = () => {
    if (!phone.matches) return clear();
    const next = leads && scrollsItself(rows) ? rows : column;
    if (next !== scroller) clear();
    const above = Math.round(column.getBoundingClientRect().top - pane.getBoundingClientRect().top) + stack;
    if (above <= 0) return clear();
    scroller = next;
    stack = above;
    pane.style.setProperty("--k2-away-stack", `${stack}px`);
    pane.setAttribute("data-head-away", scroller === rows ? "table" : "column");
    shown = Number.NaN;
    follow();
  };
  // a new width, a font, a filter that wraps or a status that comes later: what stands above the column changes the
  // column's height in a pane of its own height, and is measured again (in the next frame, as measuring changes the
  // column's size, which the table's own observer watches)
  let frame = 0;
  const later = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      measure();
    });
  };
  const sizes = new ResizeObserver(later);
  sizes.observe(pane);
  sizes.observe(column, { box: "border-box" });
  // past the phone's width the page lays out anew: what this module set goes at once, so the wide screen's module
  // measures the page without it, and the phone's page is measured once the other has gone
  const turn = () => {
    clear();
    later();
  };
  // the focus that comes to a part that went up brings it back into sight, as a scroller would
  const reveal = (event: FocusEvent) => {
    const target = event.target;
    if (!scroller || !(shown > 0) || !(target instanceof Element) || column.contains(target)) return;
    const top = target.getBoundingClientRect().top - pane.getBoundingClientRect().top + shown;
    if (top < shown) scroller.scrollTop = Math.max(0, top);
  };
  rows.addEventListener("scroll", follow, { passive: true });
  column.addEventListener("scroll", follow, { passive: true });
  pane.addEventListener("focusin", reveal);
  phone.addEventListener("change", turn);
  measure();
  return () => {
    sizes.disconnect();
    cancelAnimationFrame(frame);
    rows.removeEventListener("scroll", follow);
    column.removeEventListener("scroll", follow);
    pane.removeEventListener("focusin", reveal);
    phone.removeEventListener("change", turn);
    clear();
  };
};
