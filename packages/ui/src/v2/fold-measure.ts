/**
 * The one measuring of a head's fold: what a bar's end folds into "…" and how far its quiet toolbar steps down
 * (`measureBar`), and how many tabs of a row have room (`measureTabs`, `settleTabs`). `bar-fold.ts` and `Tabs` call it
 * once the page is alive, and the page's own script calls it before the browser first paints (`fold-prepaint.ts`, sent
 * by `Workspace`), so the server's page shows what the live page keeps: no head moves when the page comes alive.
 *
 * Each function reads only the elements it is given and attributes the server writes as well: `data-k2-submenu` on an
 * action's menu that folds as a submenu, `data-k2-offers` on a "…" of the end that takes the folded buttons. Nothing in
 * them names anything outside their own body, so the server can send their text as the page's script.
 */

/** The buttons a bar may fold into "…"; the one list for the fold and for `measureV2Layout`. */
export const foldable =
  '.k2-btn:not([data-variant="primary"], [data-floats], [data-closes], [aria-haspopup], [popover]), :is(button, a).k2-chip:not([popover])';

/**
 * Where a row's parts stand: its start (one part or several, such as a record's sign, name and kinds) and its end,
 * as selectors from the row. A `Bar` by default; a record's head (`RecordHead`) names its own.
 */
export type FoldParts = {
  start: string;
  end: string;
  /**
   * The start's words that may take more lines before they are cut, such as a record's name on the phone: as many as
   * the stylesheet gives them in `--k2-name-lines`. They need no more room than the least width in which they fit.
   */
  name?: string;
};

/** What one bar folds, the "…" that takes it, and the least of a toolbar in its row (`--k2-quiet-least`). */
export type BarFound = {
  folded: HTMLElement[];
  /** Whether the folded parts hold one the "…" lists (a button, or an action's menu), not people or a trend alone. */
  listed?: boolean;
  host: HTMLElement | undefined;
  /** The "…" that takes the folded buttons has left the head (`Menu hosted`): the host's "…" opens it. */
  away?: boolean;
  least?: number;
  /** False where the fold read no least for a toolbar in the bar's row: the bar keeps its cut (`data-k2-fitted`). */
  fitted?: boolean;
};

/**
 * What one bar folds, read while it is measured (`data-k2-measuring`: every part at its whole width, every tab and no
 * "Mehr"): the parts of its end from the last one on, until the end fits beside the whole start. The primary, the
 * head's twin of the floating button (`[data-floats]`), a closing × (`[data-closes]`), a menu, a search and anything
 * that is no button never fold; the people a head shows give way with the buttons, unlisted. `bar`: the row is a
 * `Bar` (a record's head names its own `parts`). `more`: the width of the start's "Mehr" where it stood, else 0.
 */
export function measureBar(row: HTMLElement, parts: FoldParts, bar: boolean, more: number): BarFound {
  // the buttons that fold (`foldable` above, kept in one text so this body stays its own)
  const plain =
    '.k2-btn:not([data-variant="primary"], [data-floats], [data-closes], [aria-haspopup], [popover]), :is(button, a).k2-chip:not([popover])';
  // The people a head shows (an `Avatar` or its stack that is no button and no link) and a trend at the end (a `Spark`,
  // such as a status row's 30 days): they give way with the buttons, in their place in the end, but have no deed, so
  // the "…" lists nothing for them.
  const givesWay = ":is(.k2-av, .k2-avs):not(button, a), .k2-spark";
  // what gives way before the start's words are cut, whatever stands after it: a trend has no words to lose
  const yieldsFirst = ".k2-spark";
  // What stands after the "…" that takes the folded buttons without folding itself: a closing ×, the primary, a menu
  // of its own (a symbol such as "Ansicht", or words such as "Filter"). A "…" that offers itself is no such menu.
  const neverFolds = '[data-variant="primary"], [data-floats], [data-closes], [aria-haspopup]';
  // whether a part folds: a button of `plain`, or the menu of an action with further choices
  const folds = (part: Element) => part.matches(plain) || part.hasAttribute("data-k2-submenu");
  // a "…" of the end that takes the folded buttons as its first section
  const offers = (part: Element) => part.hasAttribute("data-k2-offers");
  // The parts of an element as laid out in its row: a wrapper of `display: contents` (an island) and a line of things
  // (`Inline`, the chips of a status row) are looked through; the bar's own "…", a popup (`[popover]`, also while it is
  // open) and whatever stands out of the flow are left out.
  const laidOut = (element: Element): HTMLElement[] =>
    [...element.children].flatMap((child) => {
      if (!(child instanceof HTMLElement) || child.classList.contains("k2-bar-fold") || child.hasAttribute("popover")) return [];
      const style = getComputedStyle(child);
      if (style.display === "contents" || child.classList.contains("k2-inline")) return laidOut(child);
      return style.position === "absolute" || style.position === "fixed" ? [] : [child];
    });
  // a record's head counts only the parts it draws (on the phone its line is the deeds at the way back's end alone)
  const starts = [...row.querySelectorAll<HTMLElement>(parts.start)].filter((part) => bar || part.getClientRects().length > 0);
  const start = starts[0] ?? null;
  // an end the server sends hidden (a head without one, for its "…") is none until the fold shows it
  const end = [row.querySelector<HTMLElement>(parts.end)].find((found) => found && !found.hidden) ?? null;
  const style = getComputedStyle(row);
  // A pane's toolbar that the head's bar holds in its own row (`Pane`'s head block, wide or beside a head of actions
  // only) shares the room with the end: it counts at the width v2.css gives it while measured. A toolbar with filters
  // (wide) counts whole, so the end's buttons fold before it gives way; a quiet one (the head's row) counts at its least,
  // its filter button's symbol, so it gives way first. Below the head's row it takes none of it.
  const toolbar = row.querySelector<HTMLElement>(':scope > [data-slot="status"] > :is(.k2-fbar, .k2-bar)');
  const toolbarBox = toolbar?.getBoundingClientRect();
  const rowBox = (end ?? start)?.getBoundingClientRect();
  const inRow = toolbarBox !== undefined && rowBox !== undefined && toolbarBox.top < rowBox.bottom && toolbarBox.bottom > rowBox.top;
  const control = Number.parseFloat(style.getPropertyValue("--k2-h-control")) || 0;
  // A selection in the head's row counts at its least, as the quiet toolbar does, and keeps it as its column's least:
  // its count and the room of its "…" and its way out (two small controls and their gaps), so the end's buttons fold
  // and the start gives way only where that does not fit, and it compacts first (#5898); also in a head without an end,
  // where nothing else folds. While measured it stands at its edge alone (v2.css): its own width is its container's,
  // which measures as if empty, and its count overflows it.
  const lead = inRow && toolbar?.matches("[data-selecting]") ? toolbar.querySelector(":scope > .k2-bar-start") : null;
  const held = lead && toolbarBox ? toolbarBox.width + lead.getBoundingClientRect().width + 2 * control : undefined;
  // A bar without an end (a pane's head of tabs only) is measured as one with an empty end: its toolbar's least, the
  // quiet steps and the "…" (which Bar then draws in an end of its own) are those of every head. A record's head
  // without its deeds keeps its own way.
  // A bar that wraps (a line of things in a narrow column) has the room of its lines; a record's head (`RecordHead`)
  // keeps its own way: its name gives way beside its actions, and on the phone it wraps. Neither reads a least, so a
  // toolbar in its row keeps the cut it has before the fold (v2.css): the bar is not fitted.
  if ((!end && !bar) || style.flexWrap !== "nowrap" || start?.querySelector(".k2-record-name"))
    return { folded: [], host: undefined, fitted: !inRow };
  // a record's head in one line (`RecordHead condense`) keeps only what never folds: every other deed goes into the "…"
  const all = row.hasAttribute("data-k2-fold-all");
  const room = all ? 0 : row.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
  const gap = Number.parseFloat(style.columnGap) || 0;
  const endStyle = end ? getComputedStyle(end) : undefined;
  const endGap = Number.parseFloat(endStyle?.columnGap ?? "") || 0;
  // the end's room for the rings of its buttons (v2.css: 4 px inside its cut, the one at the far edge outside the bar)
  const rings =
    (Number.parseFloat(endStyle?.paddingLeft ?? "") || 0) +
    (Number.parseFloat(endStyle?.paddingRight ?? "") || 0) +
    (Number.parseFloat(endStyle?.marginRight ?? "") || 0);
  const controls = end ? laidOut(end).filter((part) => part.getClientRects().length > 0) : [];
  // the room a part takes in the row: a head's search open over its neighbours takes its 36 px place, not its field
  // (its negative margins). A positive margin is never counted: an `auto` one, such as the way out of a selection at
  // the bar's end, reads back as the free room itself, and counting it folds the bar, frees room and unfolds it again
  const widths = controls.map((part) => {
    const own = getComputedStyle(part);
    const pulled = Math.min(0, Number.parseFloat(own.marginLeft) || 0) + Math.min(0, Number.parseFloat(own.marginRight) || 0);
    return part.getBoundingClientRect().width + pulled;
  });
  const endBox = end?.getBoundingClientRect();
  // A quiet toolbar in the head's row gives way in steps (coordinator 29.11., W3 #4671): its words and the order and the
  // grouping go first (into its menu "Ansicht", by layout), then it keeps its least while the end's buttons and the
  // other tabs give way: the filter's symbol, the quick filter, the count and "Ansicht" (room a selection then takes
  // without moving anything, #5898). Then the count goes, then "Ansicht" or the quick filter into the "…" (whichever
  // keeps the other in the line), then the other, and last the filter's symbol, only so the open tab and the primary
  // stay. In a pane of 480 to 560 px v2.css takes the quick filter out of the line, and the "…" offers it (#5921).
  const quiet = inRow && toolbar?.matches(".k2-fbar[data-quiet]") ? toolbar : undefined;
  const filter = quiet
    ? [...quiet.querySelectorAll<HTMLElement>(":scope > .k2-btn, .k2-fbar-add .k2-btn")].find(
        (button) => button.getClientRects().length > 0 && folds(button),
      )
    : undefined;
  const view = quiet?.querySelector<HTMLElement>(".k2-fbar-more .k2-btn") ?? undefined;
  const shown = (part: HTMLElement | null | undefined) =>
    part && part.getClientRects().length > 0 ? part.getBoundingClientRect().width + 4 : 0;
  const countWidth = shown(quiet?.querySelector<HTMLElement>(".k2-fbar-results"));
  // the quick filter stands first in the end and leaves last (v2.css); where it leaves the line, the "…" offers it
  const quick = quiet?.querySelector<HTMLElement>(".k2-fbar-tail > .k2-fbar-quick");
  const quickWidth = shown(quick);
  const quickChip = quick?.querySelector<HTMLElement>(":scope > .k2-chip") ?? undefined;
  // the quiet bar's least at each step (v2.css: the filter's symbol, a gap of 4, the end with its quick filter and its
  // count, and the room that "Ansicht" waits in)
  const steps = {
    count: control + 4 + quickWidth + countWidth + (view ? control + 4 : 0),
    quick: control + 4 + quickWidth + (view ? control + 4 : 0),
    quickAlone: control + 4 + quickWidth,
    view: control + (view ? 4 + control + 4 : 0),
    symbol: control,
  };
  const beside = quiet ? steps.count + gap : inRow && toolbarBox ? (held ?? toolbarBox.width) + gap : 0;
  // the gap before each part: its own line's (the chips of an `Inline` stand at that line's gap), the end's between
  // parts of different lines
  const gaps = controls.map((part, index) => {
    if (index === 0) return 0;
    const parent = part.parentElement;
    return parent && parent === controls[index - 1]!.parentElement && parent !== end
      ? Number.parseFloat(getComputedStyle(parent).columnGap) || 0
      : endGap;
  });
  // the end's last "…" menu, after which stand only parts that never fold (a closing ×, the primary, a menu of its
  // own), takes the folded buttons: nothing new stands beside it, and nothing after the ×
  const last = [...controls].reverse().find((part) => offers(part) || part.hasAttribute("data-k2-submenu") || !part.matches(neverFolds));
  // A hosted "…" that has left the head for the host's bar (`Menu hosted`) takes them there: the host's "…" opens it
  // (`hostedMenus`), so the head draws no second one. It stands nowhere in the end, so it takes no room.
  const away = end
    ? [...end.querySelectorAll<HTMLElement>("[data-k2-offers][data-hosted]")].find((offered) => offered.getClientRects().length === 0)
    : undefined;
  const host = away ?? (last && offers(last) ? last : undefined);
  const own = end?.querySelector<HTMLElement>(":scope > .k2-bar-fold:not([hidden]) .k2-btn");
  // the bar's own "…" is a button of the bar's own height for controls, as square as an icon button
  // before it is drawn, as wide as a control of the bar (`--k2-h-control`), not as low a chip as the end may hold
  const moreWidth = host
    ? 0
    : (own?.getBoundingClientRect().width ?? Math.max(control, ...controls.map((part) => part.getBoundingClientRect().height)));
  // A bar's start: its parts with the gap after each (the last one's before the end). A record's head: the room before
  // its deeds as laid out while measured (v2.css), so the sign's margins, the facts, every gap and the deeds' own margin
  // count as they stand; where it draws no start (the deeds at the way back's end on the phone), none.
  const startBox = bar
    ? starts.reduce((sum, part) => sum + part.getBoundingClientRect().width + gap, 0)
    : starts.length === 0 || !endBox
      ? 0
      : style.direction === "rtl"
        ? row.getBoundingClientRect().right -
          (Number.parseFloat(style.borderRightWidth) || 0) -
          (Number.parseFloat(style.paddingRight) || 0) -
          endBox.right
        : endBox.left - row.getBoundingClientRect().left - row.clientLeft - (Number.parseFloat(style.paddingLeft) || 0);
  let used = rings + beside + startBox + widths.reduce((sum, width) => sum + width, 0) + gaps.reduce((sum, width) => sum + width, 0);
  const folded: HTMLElement[] = [];
  // A trend gives way before a word of the start is cut: it goes, the last first, while the start's whole words (not
  // its least, which a status row measures at 40 %) do not fit beside the end. A status row's lead so wins over its spark.
  let whole = used + starts.reduce((sum, part) => sum + Math.max(0, part.scrollWidth - part.getBoundingClientRect().width), 0);
  for (let index = controls.length - 1; index >= 0 && whole > room; index--) {
    const part = controls[index]!;
    if (!part.matches(yieldsFirst)) continue;
    folded.unshift(part);
    used -= widths[index]! + gaps[index]!;
    whole -= widths[index]! + gaps[index]!;
  }
  // A name of more lines is over only where its whole words do not fit them in the room the rest leaves it: tried at that
  // width (measured, one line at its whole width, before), so a deed folds only for a name that would be cut.
  const name = parts.name ? row.querySelector<HTMLElement>(parts.name) : null;
  const lines = name ? Number.parseFloat(getComputedStyle(name).getPropertyValue("--k2-name-lines")) || 1 : 1;
  const line = name?.getBoundingClientRect();
  // one try for each room a fold leaves, and none for a part that does not fold; v2.css stops the words after one line
  // more than they have, so a try lays out no more than that
  let tried = Number.NaN;
  let tall = false;
  const over = () => {
    if (!name || !line || lines <= 1 || used <= room) return used > room;
    if (used === tried) return tall;
    tried = used;
    const width = room - (used - line.width);
    if (width <= 0) {
      tall = true;
      return tall;
    }
    name.style.width = `${width}px`;
    // more lines than it has, or a word wider than the room (v2.css breaks none while measured)
    tall = name.getBoundingClientRect().height > lines * line.height + 0.5 || name.scrollWidth > width + 1;
    name.style.removeProperty("width");
    return tall;
  };
  // not a fraction over: the start would give that fraction, and a tab of it would hide
  for (let index = controls.length - 1; index >= 0 && over(); index--) {
    const part = controls[index]!;
    if (folded.includes(part)) continue;
    const listed = folds(part);
    if (!listed && !part.matches(givesWay)) continue;
    folded.unshift(part);
    used -= widths[index]! + gaps[index]!;
    // the "…" comes with the first part that is listed in it
    if (listed && !folded.slice(1).some((other) => folds(other)) && moreWidth) used += moreWidth + endGap;
  }
  // The quiet toolbar's later steps, measured against the start's least (its open tab and "Mehr"): while the other tabs
  // can still give way it keeps the quick filter and the count; then the count goes, then "Ansicht" or the quick filter
  // into the "…", then the other, and last the filter's symbol into the "…" (each with its entries one level further
  // in). v2.css takes the toolbar's column away once its symbol went.
  let keep = quiet ? steps.count : 0;
  if (quiet) {
    // The least a bar's start gives way to: its open tab with "Mehr" beside it (a start of tabs; "Mehr" as wide as it
    // stood, else about as wide as the open tab and never narrower than two controls), else all of it.
    const least = () => {
      if (!start) return 0;
      const nav = start.querySelector<HTMLElement>(".k2-tabs-nav");
      const open = nav?.querySelector<HTMLElement>(':scope > .k2-tabs > .k2-tab[aria-current="page"]');
      if (!nav || !open) return start.getBoundingClientRect().width;
      const width = open.getBoundingClientRect().width;
      return width + (Number.parseFloat(getComputedStyle(nav).columnGap) || 0) + (more || Math.max(width, 2 * control));
    };
    const startLeast = least();
    const atLeast = () => used - (start ? start.getBoundingClientRect().width : 0) + startLeast;
    const give = (next: number) => {
      used -= keep - next;
      keep = next;
    };
    const listOne = (part: HTMLElement) => {
      const listed = folded.some(folds);
      folded.unshift(part);
      if (!listed && moreWidth) used += moreWidth + endGap;
    };
    // a quick filter that v2.css takes out of the line (a pane under 560 px) is an entry of the "…" from the start
    if (quickChip && !quickWidth && folds(quickChip)) listOne(quickChip);
    if (atLeast() > room) give(quickWidth ? steps.quick : steps.view);
    // The quick filter stays where "Ansicht" going into the "…" leaves it room (its deeds stay one menu away); where
    // even that is too little, it goes into the "…" itself where it is pressable (a `Chip` with `onClick` or `href`;
    // one without a deed only leaves the line), and "Ansicht" keeps its place.
    if (atLeast() > room && quickWidth) {
      const viewAway = view !== undefined && folds(view);
      const opened = folded.some(folds) || !moreWidth ? 0 : moreWidth + endGap;
      if (viewAway && atLeast() - (keep - steps.quickAlone) + opened <= room) {
        give(steps.quickAlone);
        listOne(view);
      } else {
        give(steps.view);
        if (quickChip && folds(quickChip)) listOne(quickChip);
      }
    }
    if (atLeast() > room && view && folds(view) && !folded.includes(view)) {
      give(steps.symbol);
      listOne(view);
    }
    // after "Ansicht", a quick filter that stayed beside the symbol goes the same way
    if (atLeast() > room && keep > steps.symbol) {
      give(steps.symbol);
      if (quickChip && folds(quickChip) && !folded.includes(quickChip)) listOne(quickChip);
    }
    if (atLeast() > room && filter) {
      used -= keep + gap;
      keep = 0;
      listOne(filter);
    }
  }
  // a fold that gives no room (one icon button into a "…" as wide) is none: the start gives way instead
  const saved =
    folded.reduce((sum, part) => {
      if (part === filter || part === view || part === quickChip) return sum;
      const index = controls.indexOf(part);
      return sum + widths[index]! + gaps[index]!;
    }, 0) - (moreWidth && folded.some(folds) ? moreWidth + endGap : 0);
  const steppedDown = quiet !== undefined && (keep !== steps.count || (quickChip !== undefined && folded.includes(quickChip)));
  if (saved <= 0 && !steppedDown && !all) return { folded: [], host: undefined, least: quiet ? steps.count : held };
  // in the end's order, as the keyboard reads it
  folded.sort((a, b) => controls.indexOf(a) - controls.indexOf(b));
  // a "…" takes only what it lists: people who gave way alone leave it as it is
  const listed = folded.some(folds);
  return {
    folded,
    listed,
    host: listed ? host : undefined,
    away: listed && host !== undefined && host === away,
    least: quiet ? keep : held,
  };
}

/** How many tabs of a row stand, from the first on (`fit`, Infinity for all), and the open tab that stays (`kept`). */
export type TabsFound = { fit: number; kept: number };

/**
 * How many tabs of a row have room, each whole (the first one too, so none is ever cut); the rest wrap below the line
 * of the tabs, where nothing shows. The open tab (`aria-current`) stays: where it would hide, it takes its place right
 * after the tabs before it that still leave it room. "Mehr", which holds the hidden tabs, takes their room itself:
 * where every tab fits in the room it and its gap take, all of them show and it goes. A row without a box yet (in a
 * dialog or a sheet before it opens) returns nothing: it keeps what it shows until it has one.
 */
export function measureTabs(row: HTMLElement): TabsFound | undefined {
  // Folded from nothing, a row's room would be the folded row's own width, which WebKit then never widens again. A row
  // that is laid out but squeezed to nothing (tabs that gave way to a title) measures.
  if (row.getClientRects().length === 0) return undefined;
  const all: TabsFound = { fit: Number.POSITIVE_INFINITY, kept: -1 };
  const tabs = [...row.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
  const gap = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
  const widths = tabs.map((tab) => tab.getBoundingClientRect().width);
  const room = row.getBoundingClientRect().width + 0.5;
  // the room of the first `count` tabs with the gaps between them
  const span = (count: number) => widths.slice(0, count).reduce((sum, width) => sum + width, 0) + gap * Math.max(0, count - 1);
  let count = 0;
  while (count < tabs.length && span(count + 1) <= room) count += 1;
  if (count === tabs.length) return all;
  // the "Mehr" that holds the hidden tabs takes their room itself: where every tab fits in the room it and its gap
  // take, all of them show and it goes (otherwise it keeps itself, once a bar's end gave the room back)
  const more = row.parentElement?.querySelector<HTMLElement>(":scope > .k2-tab[data-k2-more]:not([hidden])");
  const navGap = Number.parseFloat(getComputedStyle(row.parentElement!).columnGap) || 0;
  if (more && span(tabs.length) <= room + navGap + more.getBoundingClientRect().width) return all;
  // the open tab that would hide stays, after as many tabs before it as leave it room
  const open = tabs.findIndex((tab) => tab.getAttribute("aria-current") === "page");
  if (open >= count && widths[open] !== undefined && widths[open] <= room) {
    let before = count;
    while (before > 0 && span(before) + gap + widths[open] > room) before -= 1;
    return { fit: before, kept: open };
  }
  return { fit: count, kept: -1 };
}

/**
 * A row of tabs measured until nothing changes, at most four times: "Mehr" and its count change the room it stands
 * in. `show` shows each result at once; the live `Tabs` and the page's script show it each their own way, in one
 * task, so the browser paints only the last.
 */
export function settleTabs(row: HTMLElement, measure: (row: HTMLElement) => TabsFound | undefined, show: (found: TabsFound) => void): void {
  let last = "";
  for (let round = 0; round < 4; round++) {
    const found = measure(row);
    if (!found) return;
    const key = `${found.fit} ${found.kept}`;
    if (key === last) return;
    last = key;
    show(found);
  }
}

/**
 * Whether a way of steps (`Steps`) fits across: every step's words stand on one line in its column, which is the
 * list's room shared by its steps less the room each step keeps at its end. Measured from the words alone, so the way
 * folds and unfolds at the same width whichever form it stands in now; a list without room (hidden) fits.
 */
export function measureSteps(list: HTMLElement): boolean {
  const steps = [...list.children].filter((step): step is HTMLElement => step instanceof HTMLElement);
  const first = steps[0];
  if (!first) return true;
  const style = getComputedStyle(list);
  const room = list.clientWidth - Number.parseFloat(style.paddingLeft) - Number.parseFloat(style.paddingRight);
  if (room <= 0) return true;
  const column = room / steps.length - Number.parseFloat(getComputedStyle(first).paddingRight);
  list.setAttribute("data-k2-measuring", "");
  const widths = steps.map((step) => step.querySelector(":scope > .k2-step-label")?.getBoundingClientRect().width ?? 0);
  list.removeAttribute("data-k2-measuring");
  return widths.every((width) => width <= column + 0.5);
}

/**
 * Whether each row's end (`Row end`) stands beside its words: it takes no more room than it leaves them, where the room
 * runs from the start of the title to the row's inner end. The end is read with its parts on one line each, so a row
 * folds and unfolds at one width whichever form it stands in now. All rows are read in one pass, so a long list lays
 * out twice, not once per row. A row without room (hidden) or without an end in sight fits.
 */
export function measureRowEnds(rows: readonly HTMLElement[]): boolean[] {
  // The end is measured beside the title whatever it stands now: under the title its padding falls away, and an end on
  // the line would then measure as fitting and swing back and forth. The caller sets the attribute again.
  for (const row of rows) {
    row.setAttribute("data-k2-measuring", "");
    row.removeAttribute("data-end-under");
  }
  const found = rows.map((row) => {
    const title = row.querySelector(":scope > .k2-row-l1");
    const end = row.querySelector(":scope > .k2-row-end");
    if (!title || !end) return true;
    const parts = [...end.children].map((part) => part.getBoundingClientRect()).filter((box) => box.width > 0);
    if (parts.length === 0) return true;
    const need =
      Math.max(...parts.map((box) => box.right)) -
      Math.min(...parts.map((box) => box.left)) +
      Number.parseFloat(getComputedStyle(end).paddingInlineStart);
    const style = getComputedStyle(row);
    const room = row.getBoundingClientRect().right - Number.parseFloat(style.paddingRight) - title.getBoundingClientRect().left;
    if (room <= 0) return true;
    return 2 * need + Number.parseFloat(style.columnGap) <= room + 0.5;
  });
  for (const row of rows) row.removeAttribute("data-k2-measuring");
  return found;
}
