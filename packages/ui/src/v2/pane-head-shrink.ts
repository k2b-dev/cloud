/**
 * A record's head over a large table (`RecordHead` as a pane's head, a `Table virtual` or `Table sticky` as its column,
 * which scrolls itself): on a wide screen the head gives way to the rows as they scroll, pixel for pixel, down to one line of 60 px
 * with its sign, its name and its deeds. Its tabs, the pane's status and the table's column head stand under it.
 *
 * The rows go with the finger and nothing jumps: the column reaches up under the head by as much as stands above it
 * (`--k2-shrink-stack`) and the table starts that far down, so every row stands where it stood. As the rows scroll by
 * `c`, the head is `c` lower (`--k2-shrink-c`) and the column reaches up `c` less, so the column stays where it is. The
 * server draws the page as it was; this module measures the head once it is at the top and marks the pane
 * (`data-head-shrinks`, `data-head-shrunk` while the head gives way). On the phone and where a person asks for less
 * motion, nothing changes.
 */

/** The head's least height: its line of sign, name and deeds. */
const LEAST = 60;
const wideQuery = "(min-width: 768px) and (prefers-reduced-motion: no-preference)";
const names = ["--k2-shrink-full", "--k2-shrink-stack", "--k2-shrink-top", "--k2-shrink-tail", "--k2-shrink-c", "--k2-shrink-p"];

export const watchHeadShrink = (pane: HTMLElement, rows: HTMLElement): (() => void) => {
  const column = pane.querySelector<HTMLElement>(":scope > .k2-scroll");
  const head = pane.querySelector<HTMLElement>(':scope > [data-slot="head"] > .k2-ohead');
  if (!column || !head || pane.hasAttribute("data-head-shrinks")) return () => {};
  const wide = matchMedia(wideQuery);
  /** How far the head gives way: its height above its least and above its tabs. */
  let range = 0;
  /** The head's measure is old (a new width): it is measured again once the head stands whole. */
  let stale = true;
  let shown = -1;
  const clear = () => {
    for (const name of names) pane.style.removeProperty(name);
    pane.removeAttribute("data-head-shrinks");
    pane.removeAttribute("data-head-shrunk");
    shown = -1;
  };
  // only while the head stands whole (no `data-head-shrunk`): it then has the height it has without this module
  const measure = () => {
    // the page as it lays out without this module (the slots are no boxes: the column's top says what stands above it)
    clear();
    const top = pane.getBoundingClientRect().top;
    const own = head.getBoundingClientRect();
    const tabs = head.querySelector<HTMLElement>(":scope > .k2-ohead-tabs")?.getBoundingClientRect();
    // the tabs stand on the head's bottom edge, inside its line: measured from its padding box, as they then stand
    const edge = own.bottom - (own.height - head.clientTop - head.clientHeight);
    const stack = Math.round(column.getBoundingClientRect().top - top);
    range = Math.max(0, Math.round(own.height - LEAST - (tabs ? own.bottom - tabs.top : 0)));
    stale = false;
    if (range === 0 || stack === 0) return clear();
    pane.style.setProperty("--k2-shrink-full", `${own.height}px`);
    pane.style.setProperty("--k2-shrink-stack", `${stack}px`);
    pane.style.setProperty("--k2-shrink-top", `${stack - range}px`);
    pane.style.setProperty("--k2-shrink-tail", `${tabs ? edge - tabs.bottom : 0}px`);
    pane.setAttribute("data-head-shrinks", "");
    shown = -1;
    follow();
  };
  const follow = () => {
    if (!wide.matches) return;
    // an old measure is taken again once the head stands whole: at the top, or before it ever gave way
    if (stale && (rows.scrollTop <= 0 || !pane.hasAttribute("data-head-shrunk"))) {
      pane.removeAttribute("data-head-shrunk");
      measure();
      return;
    }
    const c = Math.min(Math.max(rows.scrollTop, 0), range);
    if (c === shown || !pane.hasAttribute("data-head-shrinks")) return;
    shown = c;
    pane.style.setProperty("--k2-shrink-c", `${c}px`);
    pane.style.setProperty("--k2-shrink-p", (range ? c / range : 0).toFixed(4));
    pane.toggleAttribute("data-head-shrunk", c > 0);
  };
  const start = () => {
    clear();
    stale = true;
    follow();
  };
  // a new width can wrap the head's facts: it is measured again once it stands whole
  let width = pane.getBoundingClientRect().width;
  const sizes = new ResizeObserver(() => {
    const now = pane.getBoundingClientRect().width;
    if (now === width) return;
    width = now;
    stale = true;
    if (!pane.hasAttribute("data-head-shrunk")) follow();
  });
  sizes.observe(pane);
  rows.addEventListener("scroll", follow, { passive: true });
  wide.addEventListener("change", start);
  start();
  return () => {
    sizes.disconnect();
    rows.removeEventListener("scroll", follow);
    wide.removeEventListener("change", start);
    clear();
  };
};
