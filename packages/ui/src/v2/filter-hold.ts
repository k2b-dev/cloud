import { layerOrigin } from "./behavior/layer-origin";
import { followList, handSearch, searchUsedAbove, setSearchUsed, takeSearch } from "./behavior/search-use";

/**
 * A FilterBar above a table or a list (`Pane controls`): what the stylesheet cannot know.
 *
 * The bar keeps its place in the column's flow, whatever it does. While it is held (`data-filters="held"` on the
 * column: a word or a filter is set, or somebody uses the bar) it sticks to the column's top; else it scrolls away. So
 * no row moves as it begins or ends to stay, and nothing here moves it while somebody scrolls. This module
 * - says whether somebody uses the bar: the focus is in it, or one of its menus or editors is open;
 * - lets it go only with the person's own next scroll, so it never leaves from under the pointer or the finger;
 * - writes its height (`--k2-filters-h`), below which the column heads and the rows stand;
 * - keeps the search on its place while what stands above it (`Pane above`) comes, goes or changes, and the rows on
 *   theirs while the bar over them grows or shrinks;
 * - keeps the room above the search once a person changes a word or a filter. What stands there is drawn from the
 *   filtered data, so it may get longer, shorter or go. More of it moves the column, not the search. Less of it first
 *   takes back what the column is scrolled by, and only the rest of the room stays empty: so when a filter goes again, the
 *   page looks as it did before it. That holds also when nobody uses the bar any more and the
 *   answer comes late. The empty room goes when nobody sees it: once the person has scrolled past it, with Back and
 *   Forward, and with another width;
 * - brings the list back to its first row when somebody types a word further down;
 * - keeps the search on its place when the server's answer brings a new pane, whatever scrolls around it;
 * - tells the list below that a person changes its search or filters (`setSearchUsed`), so it stays where it is and does
 *   not go to a place that was kept for the new query.
 */

/** The keys that scroll a list, on the page or through its rows. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
/** What changes the height of what stands above the bar without a change in the page's elements. */
const SETTLED = ["transitionend", "animationend", "load"];
/** A press on one of these goes on to something else than the answer to the filter. */
const DEEDS = 'a[href], button, [role="button"], [data-virtual-index]';

/** What scrolls the column: the column itself, or the page of a stacked split around it. */
const scrollerOf = (column: HTMLElement): HTMLElement => {
  for (let element: HTMLElement | null = column; element; element = element.parentElement)
    if (/^(auto|scroll)$/.test(getComputedStyle(element).overflowY)) return element;
  return document.documentElement;
};

export type FilterHold = {
  /** The query or an editor changed: whether the bar is needed is read again. */
  update: () => void;
  /**
   * The person asked for another result in the bar, or the page's state holds another word or another filter. The page
   * may answer with a new pane.
   */
  changed: () => void;
  stop: () => void;
};

export const holdFilters = (
  bar: HTMLElement,
  options: {
    /** A word or a filter is set. */
    set: () => boolean;
    /** The word and the filters as text, without the order and the grouping. */
    query: () => string;
    /** An editor, the filter sheet or a dialog of the bar is open. */
    editing: () => boolean;
    /** The bar stays although nothing is set: while somebody uses it, and until they scroll on. */
    stay: (on: boolean) => void;
  },
): FilterHold | undefined => {
  const box = bar.closest<HTMLElement>(".k2-filters");
  const column = box?.parentElement;
  const above = column?.querySelector<HTMLElement>(":scope > .k2-above");
  if (!box || !column || !above || typeof ResizeObserver === "undefined") return;
  let scroller = scrollerOf(column);
  let needed = false;
  let used = false;
  /** The person scrolled on their own since the bar was last needed. */
  let own = false;
  /** How far this module moved a column that stood at its top, to keep the search on its place. */
  let pushed = 0;
  let pressed = false;
  let height = box.getBoundingClientRect().height;
  let room = above.getBoundingClientRect().height;
  /** How much of that room was filled when it was read last; the rest of it is kept (`pin`). */
  let filled = room;
  /** The place the browser leaves as it brings the focus into the bar; it goes back there until the person moves on. */
  let leaving: number | undefined;
  /** A word or a filter changed here: the room above the bar gets no smaller (`drop` ends that). */
  let kept = false;
  /** The answer to that change may still come, also when nobody uses the bar any more. */
  let due = false;
  /** The person asked for another result and did nothing else since, so a new pane with it takes over the place. */
  let sent = false;
  /** Back or Forward changes the query now, not the bar. */
  let travelling = false;
  /** The query when nobody used the bar last. */
  let rest = options.query();
  /** The width `room` belongs to. */
  let width = above.getBoundingClientRect().width;
  /** The offset at the last scroll, or as this module left it. */
  let last = scroller.scrollTop;
  /** Where the person left the column. Nothing that this module moves for the room above the bar changes it. */
  let chosen = last;
  const scrollTo = (top: number) => {
    scroller.scrollTop = top;
    last = scroller.scrollTop;
  };
  const viewTop = () => (scroller === document.documentElement ? 0 : scroller.getBoundingClientRect().top + scroller.clientTop);
  /** The offset at which the bar reaches the top of the view. */
  const natural = () => above.getBoundingClientRect().bottom - viewTop() + scroller.scrollTop;
  const held = () => needed || options.set();

  // The column can always scroll as far as the bar's own place, so a search with few results stays where it is.
  const view = () => column.style.setProperty("--k2-filters-view", `${scroller.clientHeight}px`);
  const write = () => column.style.setProperty("--k2-filters-h", `${height}px`);

  /** The element stands in the bar, or in a menu or a dialog that was opened from it. */
  const belongs = (start: Element | null) => {
    for (let element = start ?? undefined; element; element = layerOrigin(element)) if (bar.contains(element)) return true;
    return false;
  };
  const uses = () => {
    return options.editing() || bar.querySelector('[aria-expanded="true"]') !== null || belongs(document.activeElement);
  };
  const pin = () => {
    if (above.style.minHeight === "") filled = room;
    above.style.minHeight = `${room}px`;
  };
  const changed = () => {
    if (travelling) return;
    kept = true;
    due = true;
    sent = true;
    pin();
  };
  /** What stands above the bar may be shorter: of the room it left, the column gives back as much as it is scrolled by. */
  const giveBack = () => {
    if (above.style.minHeight === "" || box.getBoundingClientRect().height === 0) return;
    const offset = scroller.scrollTop;
    above.style.minHeight = "";
    const now = above.getBoundingClientRect().height;
    const back = Math.max(0, Math.min(offset, filled - now));
    room -= back;
    pin();
    filled = now;
    const top = offset - back;
    // without the room the browser may have moved a short column itself
    if (scroller.scrollTop !== top) scrollTo(top);
    pushed = Math.max(0, pushed - back);
  };
  /** What stands above the bar takes its own height again. */
  const drop = () => {
    kept = false;
    due = false;
    if (!used) above.style.minHeight = "";
  };
  const failed = () => above.querySelector('.k2-notice[data-tone="bad"]') !== null;
  /** Nobody uses the bar any more. */
  const settle = () => {
    if (used) return;
    const same = options.query() === rest;
    if (same) due = false;
    if (!kept) above.style.minHeight = "";
    // what came above the search meanwhile comes into view now, unless the person scrolled on, or it came with a filter
    if (pushed > 0 && Math.abs(scroller.scrollTop - pushed) < 1 && ((same && !options.set()) || failed())) scrollTo(0);
    pushed = 0;
    rest = options.query();
  };
  // after the click that ends the use, so nothing moves between a press and its release
  const later = () => setTimeout(settle);
  const update = () => {
    const now = uses();
    if (now && !used) pin();
    if (!now && used && !pressed) later();
    used = now;
    if (now || options.set()) {
      if (!needed) view();
      needed = true;
      own = false;
      options.stay(true);
    } else if (needed) {
      needed = false;
      own = false;
      if (scroller.scrollTop <= natural()) options.stay(false);
    }
  };

  let frame = 0;
  const sizes = new ResizeObserver(() => {
    // a pane out of sight, or one that a page swap just took out, has no size; a pane that shows again is as it was
    if (box.getBoundingClientRect().height === 0) return;
    const next = scrollerOf(column);
    const turned = next !== scroller;
    if (turned) {
      scroller.removeEventListener("scroll", scrolled);
      scroller.removeEventListener("scrollend", ended);
      scroller.style.overflowAnchor = "";
      sizes.unobserve(scroller);
      scroller = next;
      scroller.style.overflowAnchor = "none";
      scroller.addEventListener("scroll", scrolled, { passive: true });
      scroller.addEventListener("scrollend", ended, { passive: true });
      // from the next frame: it stands around the bar, and a delivery that adds such an element ends in an error
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => sizes.observe(scroller));
      last = scroller.scrollTop;
      chosen = last;
    }
    if (needed) view();
    const before = { height, room };
    height = box.getBoundingClientRect().height;
    room = above.getBoundingClientRect().height;
    write();
    if (used || kept) pin();
    const wide = above.getBoundingClientRect().width;
    if (wide !== width) {
      width = wide;
      // not in this delivery, which would change a box it has just delivered
      if (kept) requestAnimationFrame(drop);
    }
    const offset = scroller.scrollTop;
    let moved = 0;
    if (room !== before.room && (offset > 0 || ((held() || due) && (used || !failed())))) moved += room - before.room;
    // over the rows, a line more or less of the bar would move them
    if (height !== before.height && offset > natural() - moved) moved += height - before.height;
    // another scroller has an offset of its own
    if (!moved || turned) return;
    const top = (offset === 0 && chosen < 1) || (pushed > 0 && Math.abs(offset - pushed) < 1);
    scrollTo(Math.max(0, offset + moved));
    if (top) pushed = scroller.scrollTop;
  });
  // a windowed list below moved its rows back for these heights already, so nothing counts twice
  followList(box, () => {
    height = box.getBoundingClientRect().height;
    room = above.getBoundingClientRect().height;
    last = scroller.scrollTop;
    leaving = undefined;
  });
  const scrolled = () => {
    if (Math.abs(scroller.scrollTop - last) >= 1) chosen = scroller.scrollTop;
    last = scroller.scrollTop;
    if (needed) return;
    if (own || last <= natural()) options.stay(false);
    if (last <= 0) column.style.removeProperty("--k2-filters-view");
  };

  // Past the bar nobody sees the empty room above it, so the rows stay where they are as it goes.
  const ended = () => {
    if (kept && !used && scroller.scrollTop > natural()) drop();
  };

  const byHand = () => {
    own = true;
    due = false;
    sent = false;
    leaving = undefined;
    setSearchUsed(column, false);
  };
  // Back and Forward lead to the place of that entry, also with the focus still in the search
  const travelled = () => {
    setSearchUsed(column, false);
    sent = false;
    travelling = true;
    setTimeout(() => {
      travelling = false;
      rest = options.query();
      drop();
    });
  };
  const keyed = (event: KeyboardEvent) => {
    if (event.target instanceof Element && belongs(event.target)) setSearchUsed(column, true);
    else if (SCROLL_KEYS.has(event.key)) byHand();
    else if (event.key === "Enter") sent = false;
  };
  // a press on the scroller itself: its scrollbar
  const press = (event: Event) => {
    pressed = true;
    const inBar = event.target instanceof Element && belongs(event.target);
    setSearchUsed(column, inBar);
    if (!inBar && event.target instanceof Element && event.target.closest(DEEDS)) sent = false;
    if (event.target === scroller) byHand();
  };
  const release = () => {
    pressed = false;
    if (!used) later();
  };
  const focused = (event: FocusEvent) => {
    const from = last;
    update();
    if (!(event.target instanceof Element) || !bar.contains(event.target) || from <= natural()) return;
    // The bar is over the rows now, wherever they are. The browser may still scroll to where it stood before.
    leaving = from;
    const back = () => {
      if (needed && leaving === from && scroller.scrollTop < from) scrollTo(from);
    };
    back();
    queueMicrotask(back);
    requestAnimationFrame(back);
  };
  const left = () => queueMicrotask(update);
  // A word typed further down: the first result stands right under the bar, which stays where it is.
  const typed = (event: Event) => {
    setSearchUsed(column, true);
    if (!(event.target instanceof HTMLInputElement) || event.target.type !== "search") return;
    changed();
    leaving = undefined;
    const top = natural();
    if (scroller.scrollTop <= top) return;
    scrollTo(top);
    chosen = last;
  };
  const menus = new MutationObserver(update);
  // The kept room hides a smaller height from `sizes`. So what changes above the bar is read in the next frame, before its
  // picture: once the list below has put its rows back, which it does with its new rows.
  let reading = 0;
  const read = () => {
    reading ||= requestAnimationFrame(() => {
      reading = 0;
      giveBack();
      // its own change of the height
      content.takeRecords();
    });
  };
  const content = new MutationObserver(read);

  write();
  // Some browsers hold the rows on their place themselves while something above them changes (scroll anchoring), at a
  // moment nobody can tell. This module does it alone, so no change counts twice.
  scroller.style.overflowAnchor = "none";
  // the pane before this one had the search in use: the bar stays in view, as if it were still that one
  const before = takeSearch(column);
  // on the same place of the screen, also where this column begins higher or lower than that one
  const past = before && before.past + viewTop() - before.view;
  if (before) {
    setSearchUsed(column, true);
    options.stay(true);
    kept = due = before.kept;
    chosen = before.chosen;
  }
  if (options.set() || past !== undefined) needed = true;
  if (needed) view();
  sizes.observe(box);
  sizes.observe(above);
  sizes.observe(scroller);
  content.observe(above, { attributes: true, characterData: true, childList: true, subtree: true });
  for (const type of SETTLED) above.addEventListener(type, read, true);
  menus.observe(bar, { attributes: true, attributeFilter: ["aria-expanded"], subtree: true });
  scroller.addEventListener("scroll", scrolled, { passive: true });
  scroller.addEventListener("scrollend", ended, { passive: true });
  column.addEventListener("wheel", byHand, { passive: true });
  column.addEventListener("touchmove", byHand, { passive: true });
  document.addEventListener("pointerdown", press, true);
  document.addEventListener("pointerup", release, true);
  document.addEventListener("pointercancel", release, true);
  document.addEventListener("keydown", keyed, true);
  document.addEventListener("focusin", focused);
  document.addEventListener("focusout", left);
  bar.addEventListener("input", typed);
  window.addEventListener("popstate", travelled, true);
  window.addEventListener("ssr:nav-popstate", travelled, true);
  if (past !== undefined) {
    // less stands above the search now than before: its room stays
    const short = -(natural() + past);
    if (short > 0 && (kept || uses())) {
      above.style.minHeight = `${room + short}px`;
      room = above.getBoundingClientRect().height;
    }
    scrollTo(natural() + past);
  }
  if (kept) pin();
  update();
  return {
    update,
    changed,
    stop: () => {
      if ((sent || (used && searchUsedAbove(column))) && box.getClientRects().length > 0)
        handSearch(column, { past: scroller.scrollTop - natural(), view: viewTop(), chosen, kept });
      cancelAnimationFrame(frame);
      sizes.disconnect();
      cancelAnimationFrame(reading);
      content.disconnect();
      for (const type of SETTLED) above.removeEventListener(type, read, true);
      menus.disconnect();
      scroller.removeEventListener("scroll", scrolled);
      scroller.removeEventListener("scrollend", ended);
      scroller.style.overflowAnchor = "";
      column.removeEventListener("wheel", byHand);
      column.removeEventListener("touchmove", byHand);
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("pointerup", release, true);
      document.removeEventListener("pointercancel", release, true);
      document.removeEventListener("keydown", keyed, true);
      document.removeEventListener("focusin", focused);
      document.removeEventListener("focusout", left);
      bar.removeEventListener("input", typed);
      window.removeEventListener("popstate", travelled, true);
      window.removeEventListener("ssr:nav-popstate", travelled, true);
      setSearchUsed(column, false);
      above.style.minHeight = "";
      column.style.removeProperty("--k2-filters-h");
      column.style.removeProperty("--k2-filters-view");
    },
  };
};
