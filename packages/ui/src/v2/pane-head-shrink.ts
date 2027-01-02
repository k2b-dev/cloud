/**
 * A record's head over a large table (`RecordHead` as a pane's head, a `Table virtual` or `Table sticky` in its
 * column that scrolls itself, pane-table-share.ts): on a wide screen the head gives way to the rows as they
 * scroll, pixel for pixel, down to one line of 60 px with its sign, its name and its deeds. Its tabs, the pane's status
 * and the table's column head stand under it.
 *
 * The rows go with the finger and nothing jumps: the column reaches up under the head by as much as stands above it
 * (`--k2-shrink-stack`) and the table starts that far down, so every row stands where it stood. As the rows scroll by
 * `c`, the head is `c` lower (`--k2-shrink-c`) and the column reaches up `c` less, so the column stays where it is, and
 * content above the table goes up with the head's lower edge. The server draws the page as it was; this module measures
 * the head once it is at the top and marks the pane (`data-head-shrinks`, `data-head-shrunk` while the head gives way).
 * Where a person asks for less motion, and in a narrow pane that shows the phone's list, nothing changes; on the phone
 * `pane-head-away.ts` takes over.
 */

/** The head's least height: its line of sign, name and deeds. */
const LEAST = 60;
const wideQuery = "(min-width: 1024px) and (prefers-reduced-motion: no-preference)";
/** What fades out as the head gives way (v2.css): once unseen, out of reach of the Tab key and assistive technology. */
const faded = ":scope > .k2-ohead-top .k2-ohead-meta, :scope > :is(.k2-ohead-facts, .k2-ohead-under, .k2-ohead-problem, .k2-ohead-note)";
/** The share of the way at which they are unseen: their opacity is `1 - 1.8 * p` (v2.css). */
const unseen = 1 / 1.8;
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
  /** The parts this module made inert, and only those: it gives back what it took. */
  const taken = new Set<Element>();
  /** Whether what fades out is unseen now. */
  let away = false;
  const reach = (gone: boolean) => {
    away = gone;
    if (!gone) {
      for (const part of taken) part.removeAttribute("inert");
      taken.clear();
      return;
    }
    for (const part of head.querySelectorAll(faded)) {
      // a part that holds the focus keeps it, and one the app made inert stays the app's
      if (taken.has(part) || part.hasAttribute("inert") || part.contains(document.activeElement)) continue;
      part.setAttribute("inert", "");
      taken.add(part);
    }
  };
  const clear = () => {
    for (const name of names) pane.style.removeProperty(name);
    pane.removeAttribute("data-head-shrinks");
    pane.removeAttribute("data-head-shrunk");
    reach(false);
    shown = -1;
  };
  // only while the head stands whole (no `data-head-shrunk`): it then has the height it has without this module
  const measure = () => {
    // the page as it lays out without this module (the slots are no boxes: the column's top says what stands above it)
    clear();
    stale = false;
    // a narrow pane shows the phone's list in place of the table: its column scrolls, and the head stays
    if (getComputedStyle(rows).display === "none") return;
    const top = pane.getBoundingClientRect().top;
    const own = head.getBoundingClientRect();
    const tabs = head.querySelector<HTMLElement>(":scope > .k2-ohead-tabs")?.getBoundingClientRect();
    // the tabs stand on the head's bottom edge, inside its line: measured from its padding box, as they then stand
    const edge = own.bottom - (own.height - head.clientTop - head.clientHeight);
    const stack = Math.round(column.getBoundingClientRect().top - top);
    range = Math.max(0, Math.round(own.height - LEAST - (tabs ? own.bottom - tabs.top : 0)));
    if (range === 0 || stack === 0) return clear();
    pane.style.setProperty("--k2-shrink-full", `${own.height}px`);
    pane.style.setProperty("--k2-shrink-stack", `${stack}px`);
    pane.style.setProperty("--k2-shrink-top", `${stack - range}px`);
    pane.style.setProperty("--k2-shrink-tail", `${tabs ? edge - tabs.bottom : 0}px`);
    pane.setAttribute("data-head-shrinks", "");
    shown = -1;
    follow();
  };
  /** Where the rows stood at a turn past the phone's width: till they move, the page still lays out anew. */
  let held = Number.NaN;
  const settling = () => rows.scrollTop === held;
  const follow = () => {
    if (!wide.matches) return;
    // an old measure is taken again once the head stands whole: at the top, or before it ever gave way (or while the
    // page lays out anew after a turn, before the rows moved)
    if (stale && (rows.scrollTop <= 0 || settling() || !pane.hasAttribute("data-head-shrunk"))) {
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
    reach(range > 0 && c / range >= unseen);
  };
  const start = () => {
    clear();
    stale = true;
    follow();
  };
  // a new width can wrap the head's facts, a font or a filter can change what stands above the column: it is measured
  // again once the head stands whole (while it gives way, its own height changes as it should)
  // (in the next frame: measuring changes the column's size, which the table's own observer watches)
  let frame = 0;
  const later = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      follow();
    });
  };
  const sizes = new ResizeObserver(() => {
    stale = true;
    if (settling() || !pane.hasAttribute("data-head-shrunk")) later();
  });
  sizes.observe(pane);
  for (const part of pane.querySelectorAll(":scope > [data-slot] > *")) sizes.observe(part);
  rows.addEventListener("scroll", follow, { passive: true });
  // a part that kept the focus while it faded out leaves the Tab key's way once the focus has left it
  const left = () => queueMicrotask(() => away && reach(true));
  head.addEventListener("focusout", left);
  // past the phone's width what this module set goes at once and the page is measured in the next frame, once the
  // phone's module (pane-head-away.ts) has taken back what it set; what lays out anew after it (a head whose parts
  // follow the width a frame later) is measured again till the rows move
  const turn = () => {
    clear();
    stale = true;
    held = rows.scrollTop;
    later();
  };
  wide.addEventListener("change", turn);
  start();
  return () => {
    sizes.disconnect();
    cancelAnimationFrame(frame);
    rows.removeEventListener("scroll", follow);
    head.removeEventListener("focusout", left);
    wide.removeEventListener("change", turn);
    clear();
  };
};
