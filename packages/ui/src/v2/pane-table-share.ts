/**
 * A large table (`Table virtual`, `Table sticky`) in a pane's column under a record's head, and the other content of that
 * column, read from the layout for as long as the page is open.
 *
 * Where the table scrolls its rows itself, the head gives way to them (pane-head-shrink.ts, pane-head-away.ts). Both
 * pull the column up under the head and give that room back inside the table. Content above the table would then stand
 * behind the head: this module marks it (`data-k2-above`), and v2.css moves it down by what the head still covers. A
 * windowed table scrolls itself only while nothing else takes room in the column (`data-k2-leads` on the table says so);
 * beside other content it flows, and the column scrolls.
 *
 * As the table begins or ends to share its column, and as content above it grows, leaves or comes, the rows that were
 * scrolled stay where they are on the screen, also where another box scrolls them from then on. At their start nothing
 * holds them, so new content is seen.
 */

/** What stands in the column and takes no room from the table: the same list as for the windowed table in v2.css. */
const aside = ".k2-slot, .k2-table-phone, .k2-selbar, .k2-unsaved, .k2-tray, .k2-floatbar, .k2-hidden-text, [popover]";

const takesRoom = (element: Element): boolean => {
  if (element.matches(aside)) return false;
  const { display, position } = getComputedStyle(element);
  if (display === "contents") return [...element.children].some(takesRoom);
  return position !== "absolute" && position !== "fixed" && element.getBoundingClientRect().height > 0;
};

/** The boxes of an element that stand in the column and can take room, now or once they show something. */
const boxes = (element: Element): Element[] => {
  if (element.matches(aside)) return [];
  const { display, position } = getComputedStyle(element);
  if (display === "contents") return [...element.children].flatMap(boxes);
  return position === "absolute" || position === "fixed" ? [] : [element];
};

/** The element scrolls its rows itself. */
export const scrollsItself = (element: HTMLElement) => {
  const { display, overflowY } = getComputedStyle(element);
  return display !== "none" && /^(auto|scroll)$/.test(overflowY);
};

/** The window of a windowed table, in the form that shows (the table or the phone's list). */
export type ShareWindow = {
  /** The offset it is about to set again, once rows that change have settled. */
  pending: () => number | undefined;
  /** The rows stand elsewhere in their column, or another box scrolls them, now at `offset`. */
  moved: (offset: number) => void;
};

/** The one table of a column that holds the rows on their place: a second one would move them twice. */
const holders = new WeakMap<HTMLElement, object>();

export const watchTableShare = (
  column: HTMLElement,
  rows: HTMLElement,
  options: {
    /** Starts what follows from the table's place: whether the head gives way to its rows. The answer stops it. */
    start: (leads: boolean) => () => void;
    window: (phone: boolean) => ShareWindow;
  },
): (() => void) => {
  const self = {};
  const holds = () => {
    if (!holders.has(column)) holders.set(column, self);
    return holders.get(column) === self;
  };
  const list = rows.nextElementSibling?.matches(".k2-table-phone") ? rows.nextElementSibling : undefined;
  const others = () => [...column.children].filter((element) => element !== rows);
  /** The table alone scrolls its rows in this column: two would share the height, and the head can follow only one. */
  const leading = () =>
    rows.hasAttribute("data-virtual")
      ? !others().some(takesRoom)
      : !others().some((element) => element.matches(".k2-table-scroll:is([data-virtual], [data-grid])"));
  /** The content above the table, marked: also what takes no room yet, so that it stands right in its first frame. */
  let marked: Element[] = [];
  const mark = () => {
    const above = others()
      .filter((element) => element.compareDocumentPosition(rows) & Node.DOCUMENT_POSITION_FOLLOWING)
      .flatMap(boxes);
    for (const element of marked) if (!above.includes(element)) element.removeAttribute("data-k2-above");
    for (const element of above) element.setAttribute("data-k2-above", "");
    marked = above;
    rows.toggleAttribute("data-k2-under", above.length > 0);
  };
  const read = () => {
    const phone = list !== undefined && rows.getClientRects().length === 0;
    const scroller = scrollsItself(rows) ? rows : column;
    const top = (phone ? list : rows).getBoundingClientRect().top - column.getBoundingClientRect().top + column.scrollTop;
    /** How much stands above the rows in the column. */
    return { phone, scroller, above: top - Number.parseFloat(getComputedStyle(column).paddingTop) };
  };
  let now = read();
  let leads: boolean | undefined;
  /** The rows' offset at the last scroll: a box that stops scrolling, or whose content got shorter, has lost it. */
  let offset = now.scroller.scrollTop;
  let stop = () => {};
  let frame = 0;
  let stale = false;

  /** The rows stand at the column's top or went past it: what stands above them is out of sight. */
  const past = (at: number) => at > 0 && (now.scroller === rows || at >= now.above);
  // while the rows are past the column's top this module holds them alone: a browser that does it too (scroll anchoring)
  // does it at a moment nobody can tell, and the move would count twice
  const anchor = () => {
    if (holds()) column.style.overflowAnchor = past(offset) ? "none" : "";
  };
  const at = () => {
    const live = now.scroller.scrollTop;
    const cut = live < offset && live >= now.scroller.scrollHeight - now.scroller.clientHeight - 1;
    return options.window(now.phone).pending() ?? (cut ? offset : live);
  };
  const follow = () => {
    stale = false;
    options.window(now.phone).moved(offset);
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
   * undelivered. There only the offset is set, and what changes the layout or draws rows waits for the next frame.
   */
  const check = ({ resized = false, hold = true } = {}) => {
    const next = leading();
    if (resized && next !== leads) return later();
    const before = now;
    const from = at();
    const held = hold && holds() && past(from);
    const turns = next !== leads;
    mark();
    if (turns) {
      stop();
      // the windowed table then scrolls itself, also beside an element that takes no room (v2.css)
      rows.toggleAttribute("data-k2-leads", next);
    }
    const found = read();
    if (found.scroller !== before.scroller || found.phone !== before.phone || Math.abs(found.above - before.above) >= 0.5) {
      now = found;
      if (now.phone === before.phone) {
        if (held) now.scroller.scrollTop = from - before.above + now.above;
        // a browser gives a box that scrolls again the offset it had before, which is not where the rows stand now
        else if (hold && holds() && now.scroller !== before.scroller) now.scroller.scrollTop = 0;
      }
      offset = now.scroller.scrollTop;
      stale = true;
    } else offset = from;
    if (turns) {
      leads = next;
      stop = options.start(next);
    }
    anchor();
    if (!stale) return;
    if (resized) later();
    else follow();
  };

  const sizes = new ResizeObserver(() => check({ resized: true }));
  let watching = 0;
  const changes = new MutationObserver((records) => {
    const added = records.flatMap((record) => (record.target === column ? [...record.addedNodes] : []));
    if (added.length > 0 || records.some((record) => record.target === column && record.removedNodes.length > 0)) watch();
    // new content that took the focus is what the person should see now: nothing scrolls it away
    check({ hold: !added.some((node) => node.contains(document.activeElement)) });
  });
  const watch = () => {
    changes.disconnect();
    sizes.disconnect();
    changes.observe(column, { childList: true });
    // another table draws rows as it scrolls, which changes nothing here; its size says what does
    const parts = others().filter((element) => !element.matches(".k2-table-scroll, .k2-table-phone"));
    for (const part of parts)
      changes.observe(part, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "class", "style"] });
    // in the next frame: content can arrive inside another observer's delivery, where a box first observed stays undelivered
    cancelAnimationFrame(watching);
    watching = requestAnimationFrame(() => {
      // the table too: at another width the phone's list takes its place, or the other way round
      for (const part of column.children) sizes.observe(part);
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
  check();
  watch();
  return () => {
    changes.disconnect();
    sizes.disconnect();
    cancelAnimationFrame(frame);
    cancelAnimationFrame(watching);
    rows.removeEventListener("scroll", scrolled);
    column.removeEventListener("scroll", scrolled);
    stop();
    rows.removeAttribute("data-k2-leads");
    rows.removeAttribute("data-k2-under");
    for (const element of marked) element.removeAttribute("data-k2-above");
    if (holds()) column.style.overflowAnchor = "";
    if (holders.get(column) === self) holders.delete(column);
  };
};
