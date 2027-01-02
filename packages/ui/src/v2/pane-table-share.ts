/**
 * A large table (`Table virtual`, `Table sticky`) in a pane's column under a record's head, and the other content of that
 * column, for as long as the page is open.
 *
 * The record's head stands first in the column (`data-head`), so the table flows there and the column alone scrolls: the
 * head and the headings of the table stay in view by v2.css. This module keeps the rows a person reads in place. As
 * content above them grows, leaves or comes, or the head does, the rows that were scrolled stay where they are on the
 * screen, also where another box scrolls them from then on: without a record's head a large table that is alone in its
 * column scrolls itself. At their start nothing holds them, so new content is seen.
 */

/** The window of a windowed table, in the form that shows (the table or the phone's list). */
export type ShareWindow = {
  /** The offset it is about to set again, once rows that change have settled. */
  pending: () => number | undefined;
  /** The rows stand elsewhere in their column, or another box scrolls them, now at `offset`. */
  moved: (offset: number) => void;
};

/** The one table of a column that holds the rows on their place: a second one would move them twice. */
const holders = new WeakMap<HTMLElement, object>();

const scrollsItself = (element: HTMLElement) => {
  const { display, overflowY } = getComputedStyle(element);
  return display !== "none" && /^(auto|scroll)$/.test(overflowY);
};

export const watchTableShare = (column: HTMLElement, rows: HTMLElement, windowOf: (phone: boolean) => ShareWindow): (() => void) => {
  const self = {};
  const holds = () => {
    if (!holders.has(column)) holders.set(column, self);
    return holders.get(column) === self;
  };
  /** The table's own form for the phone, which shows in its place. */
  const list = rows.nextElementSibling?.matches(".k2-table-phone") ? rows.nextElementSibling : undefined;
  const headed = () => column.hasAttribute("data-head");
  const read = () => {
    const phone = list !== undefined && rows.getClientRects().length === 0;
    const scroller = !phone && scrollsItself(rows) ? rows : column;
    const edge = column.getBoundingClientRect().top;
    const top = (phone ? list : rows).getBoundingClientRect().top - edge + column.scrollTop;
    // a record's head stands in the column and a plain one above it, so the column itself begins elsewhere under each
    const begins = edge - (column.parentElement?.getBoundingClientRect().top ?? 0);
    return {
      phone,
      scroller,
      /** How far the column scrolls until the rows stand under what stays at its top; a table of its own starts there. */
      above: scroller === rows ? 0 : top - (Number.parseFloat(getComputedStyle(column).scrollPaddingTop) || 0),
      /** Where the rows stand in the pane while nothing is scrolled. */
      top: begins + (scroller === rows ? top - column.scrollTop : top),
      headed: headed(),
    };
  };
  let now = read();
  /** The rows' offset at the last scroll: a box that stops scrolling, or whose content got shorter, has lost it. */
  let offset = now.scroller.scrollTop;
  let frame = 0;
  let stale = false;

  /** What stands above the rows is out of sight. */
  const past = (at: number) => at > 0 && at >= now.above;
  // While the rows are past the column's top this module holds them alone: a browser that does it too (scroll anchoring)
  // does it at a moment nobody can tell, and the move would count twice. The column says so by an attribute of this module
  // (v2.css): its style belongs to the search of a list, which holds the rows too (filter-hold.ts).
  const anchor = () => {
    if (holds()) column.toggleAttribute("data-k2-holds", now.headed && past(offset));
  };
  const at = () => {
    const live = now.scroller.scrollTop;
    const cut = live < offset && live >= now.scroller.scrollHeight - now.scroller.clientHeight - 1;
    return windowOf(now.phone).pending() ?? (cut ? offset : live);
  };
  const follow = () => {
    stale = false;
    windowOf(now.phone).moved(offset);
  };
  const later = () => {
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      check();
      if (stale) follow();
    });
  };
  /**
   * Reads the column again. `resized`: inside a resize observer's delivery, where a box that changes its size stays
   * undelivered. There only the offset is set, and what draws rows waits for the next frame.
   */
  const check = ({ resized = false, hold = true } = {}) => {
    const before = now;
    const found = read();
    if (!before.headed && !found.headed) {
      now = found;
      offset = now.scroller.scrollTop;
      return;
    }
    // without a record's head the browser holds the rows itself, and may have moved them already as it laid out the head
    // that came: then the offset before counts, or the head's height would count twice
    const from = before.headed ? at() : (windowOf(before.phone).pending() ?? offset);
    const held = hold && holds() && past(from);
    now = found;
    const turned = found.scroller !== before.scroller;
    if (turned || found.phone !== before.phone || Math.abs(found.top - before.top) >= 0.5) {
      if (found.phone === before.phone) {
        if (held) found.scroller.scrollTop = from - before.top + found.top;
        // a browser gives a box that scrolls again the offset it had before, which is not where the rows stand now
        else if (hold && holds() && turned) found.scroller.scrollTop = 0;
      }
      offset = found.scroller.scrollTop;
      stale = true;
    } else offset = from;
    anchor();
    if (!stale) return;
    if (resized) later();
    else follow();
  };

  const sizes = new ResizeObserver(() => check({ resized: true }));
  let watching = 0;
  /** What stands in the column beside the rows, also in the places that draw no box of their own. */
  const parts = () =>
    [...column.children].flatMap((part) => (part !== rows && part !== list && part.matches(".k2-slot") ? [...part.children] : [part]));
  const changes = new MutationObserver((records) => {
    const added = records.flatMap((record) => (record.target === column ? [...record.addedNodes] : []));
    // new content that took the focus is what the person should see now: nothing scrolls it away
    check({ hold: !added.some((node) => node.contains(document.activeElement)) });
    watch();
  });
  const watch = () => {
    changes.disconnect();
    sizes.disconnect();
    changes.observe(column, { childList: true, attributes: true, attributeFilter: ["data-head"] });
    for (const slot of column.querySelectorAll(":scope > .k2-slot")) changes.observe(slot, { childList: true });
    cancelAnimationFrame(watching);
    // in the next frame: content can arrive inside another observer's delivery, where a box first observed stays undelivered
    watching = requestAnimationFrame(() => {
      // the table too: at another width the phone's list takes its place, or the other way round
      for (const part of parts()) sizes.observe(part);
    });
  };
  const scrolled = (event: Event) => {
    // a turn that waits for its frame keeps the offset from before it
    if (event.target !== now.scroller || frame) return;
    offset = now.scroller.scrollTop;
    anchor();
  };
  rows.addEventListener("scroll", scrolled, { passive: true });
  column.addEventListener("scroll", scrolled, { passive: true });
  anchor();
  watch();
  return () => {
    changes.disconnect();
    sizes.disconnect();
    cancelAnimationFrame(frame);
    cancelAnimationFrame(watching);
    rows.removeEventListener("scroll", scrolled);
    column.removeEventListener("scroll", scrolled);
    // only the table that held the rows takes that back
    if (holders.get(column) !== self) return;
    column.removeAttribute("data-k2-holds");
    holders.delete(column);
  };
};
