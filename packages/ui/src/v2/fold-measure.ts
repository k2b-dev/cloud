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

/**
 * The buttons a bar may fold into "…"; the one list for the fold and for `measureV2Layout`. A menu never folds; a
 * `Button opensSide` does, also once its drawer has marked it `aria-haspopup`.
 */
export const foldable =
  '.k2-btn:not([data-variant="primary"], [data-floats], [data-closes], [aria-haspopup]:not([data-opens-side]), [popover]), :is(button, a).k2-chip:not([popover])';

/**
 * Where a row's parts stand: its start (one part or several, such as a record's sign, name and kinds) and its end,
 * as selectors from the row. A `Bar` by default; a record's head (`RecordHead`) names its own.
 */
export type FoldParts = {
  start: string;
  end: string;
};

/** What one bar folds, the "…" that takes it, and the least of a toolbar in its row (`--k2-quiet-least`). */
export type BarFound = {
  folded: HTMLElement[];
  /** Whether the folded parts hold one the "…" lists (a button, or an action's menu), not people or a trend alone. */
  listed?: boolean;
  host: HTMLElement | undefined;
  /** The "…" that takes the folded buttons has left the head (`Menu hosted`): the host's "…" opens it. */
  away?: boolean;
  /** The tabs beside the name of a pane's head have no room there: they take a row of 40 px under it (v2.css). */
  below?: boolean;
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
 * `stands`: whether the tabs stand below the name already, where only words changed since (a count in a tab): they stay
 * there, so the content under the head does not move.
 */
export function measureBar(row: HTMLElement, parts: FoldParts, bar: boolean, more: number, stands?: boolean): BarFound {
  // the buttons that fold (`foldable` above, kept in one text so this body stays its own)
  const plain =
    '.k2-btn:not([data-variant="primary"], [data-floats], [data-closes], [aria-haspopup]:not([data-opens-side]), [popover]), :is(button, a).k2-chip:not([popover])';
  // The people a head shows (an `Avatar` or its stack that is no button and no link) and a trend at the end (a `Spark`,
  // such as a status row's 30 days): they give way with the buttons, in their place in the end, but have no deed, so
  // the "…" lists nothing for them.
  const givesWay = ":is(.k2-av, .k2-avs):not(button, a), .k2-spark";
  // what gives way before the start's words are cut, whatever stands after it: a trend has no words to lose
  const yieldsFirst = ".k2-spark";
  // What stands after the "…" that takes the folded buttons without folding itself: a closing ×, the primary, a menu
  // of its own (a symbol such as "Ansicht", or words such as "Filter"). A "…" that offers itself is no such menu.
  const neverFolds = '[data-variant="primary"], [data-floats], [data-closes], [aria-haspopup]:not([data-opens-side])';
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
  // a record's head counts only the parts it draws (the phone leaves its kinds out)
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
  // Match the fractional widths of the parts. clientWidth rounds the available space to whole pixels.
  const room =
    row.getBoundingClientRect().width -
    (Number.parseFloat(style.borderLeftWidth) || 0) -
    (Number.parseFloat(style.borderRightWidth) || 0) -
    (Number.parseFloat(style.paddingLeft) || 0) -
    (Number.parseFloat(style.paddingRight) || 0);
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
  // its deeds as laid out while measured (v2.css), so every gap and the deeds' own margin count as they stand.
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
  // Tabs beside the name of a pane's head: where both and the whole end do not fit, the tabs take a row of their own
  // before a word of the name is cut or a button folds. On the phone they have one already (out of the flow, v2.css).
  // A list in a `Pane.Split` gets narrower once an entry opens beside it, and nobody knows yet by how much: its tabs
  // stand beside the name only where both fit in 320 px, with the end as small as a narrow head draws it. So opening
  // an entry beside a list of 320 px or more moves neither.
  const pane = bar && row.matches('.k2-pane > [data-slot="head"] > .k2-bar') ? row.parentElement?.parentElement : null;
  const views = pane ? start?.querySelector<HTMLElement>(":scope > :is(.k2-t-lead, .k2-strong) ~ .k2-tabs-nav") : null;
  const viewsStyle = views ? getComputedStyle(views) : undefined;
  const viewsRoom =
    start && views && viewsStyle && viewsStyle.position !== "absolute"
      ? views.getBoundingClientRect().width +
        (Number.parseFloat(viewsStyle.marginLeft) || 0) +
        (Number.parseFloat(viewsStyle.marginRight) || 0) +
        (Number.parseFloat(getComputedStyle(start).columnGap) || 0)
      : 0;
  const list = pane?.matches(".k2-split > .k2-pane:not([data-detail])") === true;
  const saving = controls.reduce(
    (sum, part, index) =>
      sum + (part.matches(".k2-btn") && part.querySelector(":scope > .k2-icon") ? Math.max(0, widths[index]! - control) : 0),
    0,
  );
  const below = viewsRoom > 0 && (stands ?? (used > room || (list && used - saving > 320 - (row.getBoundingClientRect().width - room))));
  if (below) used -= viewsRoom;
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
  // The title of an open entry's bar has two lines (`--k2-name-lines`, v2.css). It is over only where its whole words do
  // not fit them in the room the rest leaves it: tried at that width (measured, one line at its whole width, before), so
  // a button folds only for a title that would be cut.
  const name = bar && used > room ? start?.querySelector<HTMLElement>(":scope > .k2-text") : null;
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
      if (!nav || !open || below) return start.getBoundingClientRect().width;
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
  if (saved <= 0 && !steppedDown) return { folded: [], host: undefined, below, least: quiet ? steps.count : held };
  // in the end's order, as the keyboard reads it
  folded.sort((a, b) => controls.indexOf(a) - controls.indexOf(b));
  // a "…" takes only what it lists: people who gave way alone leave it as it is
  const listed = folded.some(folds);
  return {
    folded,
    listed,
    host: listed ? host : undefined,
    away: listed && host !== undefined && host === away,
    below,
    least: quiet ? keep : held,
  };
}

/** How many tabs of a row stand, from the first on (`fit`, Infinity for all), and the open tab that stays (`kept`). */
export type TabsFound = { fit: number; kept: number };

/**
 * How many tabs of a row have room, each whole (the first one too, so none is ever cut); the rest wrap below the line
 * of the tabs, where nothing shows. The open tab (`aria-current`) stays: where it would hide, it takes its place right
 * after the tabs before it that still leave it room. "Mehr", which holds the hidden tabs, takes their room itself:
 * where every tab fits in the room it and its gap take, all of them show and it goes. Before a tab hides, the tabs move
 * closer together, from 24 px down to 16 px (`--k2-tabs-gap`, which this writes). A row without a box yet (in a dialog
 * or a sheet before it opens) returns nothing: it keeps what it shows until it has one.
 */
export function measureTabs(row: HTMLElement): TabsFound | undefined {
  // Folded from nothing, a row's room would be the folded row's own width, which WebKit then never widens again. A row
  // that is laid out but squeezed to nothing (tabs that gave way to a title) measures.
  if (row.getClientRects().length === 0) return undefined;
  const all: TabsFound = { fit: Number.POSITIVE_INFINITY, kept: -1 };
  const tabs = [...row.children].filter((child): child is HTMLElement => child instanceof HTMLElement);
  // measured from the whole gap: the room of tabs that stand closer is their own width
  const nav = row.parentElement;
  nav?.style.removeProperty("--k2-tabs-gap");
  row.style.removeProperty("width");
  const whole = Number.parseFloat(getComputedStyle(row).columnGap) || 0;
  let gap = whole;
  const widths = tabs.map((tab) => tab.getBoundingClientRect().width);
  // the browser wraps a tab that is over by its smallest step (1/64 px), so no more than a float's error counts as room
  const wide = () => row.getBoundingClientRect().width + 0.01;
  const room = wide();
  // the room of the first `count` tabs with the gaps between them
  const span = (count: number) => widths.slice(0, count).reduce((sum, width) => sum + width, 0) + gap * Math.max(0, count - 1);
  let count = 0;
  while (count < tabs.length && span(count + 1) <= room) count += 1;
  if (count === tabs.length) return all;
  // the "Mehr" that holds the hidden tabs takes their room itself: where every tab fits in the row without it, all of
  // them show and it goes (otherwise it keeps itself, once a bar's end gave the room back). That room is read with
  // "Mehr" out of the flow, not counted: beside a title or a button the tabs share a bar's shortage, so their row gets
  // less than "Mehr" and its gap back. Out of the flow, not hidden, so a "Mehr" with the focus keeps it.
  const more = nav?.querySelector<HTMLElement>(":scope > .k2-tab[data-k2-more]:not([hidden])");
  if (more) more.style.position = "absolute";
  const free = wide();
  if (more) more.style.position = "";
  if (span(tabs.length) <= free) return all;
  // closer together, as far as they need to, before one hides
  const closest = Math.min(whole, 16);
  const closer = Math.floor((whole - (span(tabs.length) - free) / Math.max(1, tabs.length - 1)) * 64) / 64;
  if (closer >= closest) {
    // as wide as before, so a row that gets room again changes its size and measures
    row.style.width = `${Math.ceil(span(tabs.length))}px`;
    nav?.style.setProperty("--k2-tabs-gap", `${closer}px`);
    return all;
  }
  gap = closest;
  nav?.style.setProperty("--k2-tabs-gap", `${closest}px`);
  count = 0;
  const left = wide();
  while (count < tabs.length && span(count + 1) <= left) count += 1;
  // the open tab that would hide stays, after as many tabs before it as leave it room
  const open = tabs.findIndex((tab) => tab.getAttribute("aria-current") === "page");
  if (open >= count && widths[open] !== undefined && widths[open] <= left) {
    let before = count;
    while (before > 0 && span(before) + gap + widths[open] > left) before -= 1;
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
 * Where a record's head (`RecordHead` as a pane's head) has room for what it holds, read from the widths of its words, so
 * the answer is the same whichever form stands now and nothing is moved to measure it. It writes attributes, one length
 * and the words the phone cut, and never makes or moves an element:
 * - `data-k2-beside` on the white row: every fact has room beside the whole name. v2.css then draws the facts of the
 *   white row there, from `--k2-facts-x` on.
 * - `data-k2-long` on the head, on the phone: the quiet line has no room under the name, so it stands whole in the
 *   white row. With a link in it (`"link"`) it stays under the name too, cut, where the link can be pressed.
 * - `data-k2-whole` on the white row, on the phone: it begins with the words the head cut, the name or the quiet line.
 *
 * The row carries its own marks: v2.css asks no row for the head before it, which WebKit forgets to ask again when
 * something comes between them (island-css-match.browser.test.ts).
 *
 * `keep`: only words or a control changed, not the width, the name or which facts there are. Nothing under the head moves
 * then, since a person may be typing there: the facts stay beside the name or in the white row, and the white row keeps
 * its height. Where their words need more room than there is, the longest give way first and end in "…"
 * (`data-k2-cut` on a fact, `--k2-name-room` for the name), whole in the tooltip. `false` decides anew and remembers the
 * height of the white row; the page's script, which runs once, leaves it out. Says whether words gave way.
 */
export function measureRecordHead(head: HTMLElement, keep?: boolean): boolean {
  const row = head.querySelector<HTMLElement>(":scope > .k2-ohead-top");
  const box = row?.querySelector<HTMLElement>(":scope > .k2-ohead-name");
  const name = box?.querySelector<HTMLElement>(":scope > .k2-record-title");
  const more = head.nextElementSibling;
  if (!row || !box || !name || !(more instanceof HTMLElement) || row.getClientRects().length === 0) return false;
  const wide = matchMedia("(min-width: 1024px)").matches;
  const line = more.querySelector<HTMLElement>(":scope > .k2-ohead-line");
  const list = line?.querySelector<HTMLElement>(":scope > .k2-ohead-facts");
  // the words the phone cut, whole in the white row: the name and the quiet line
  const wholeName = more.querySelector<HTMLElement>(":scope > .k2-ohead-whole > b");
  const wholeLine = more.querySelector<HTMLElement>(":scope > .k2-ohead-whole > span");
  // what can take a further line on the phone: these, and a name over tabs
  const wraps = [wholeName, wholeLine, head.hasAttribute("data-tabs") ? name : null].filter((part) => part !== null);
  // what gave way before has its whole words again while they are read
  const uncut = (fact: HTMLElement) => {
    if (!fact.hasAttribute("data-k2-cut")) return;
    fact.removeAttribute("data-k2-cut");
    fact.style.removeProperty("max-width");
    fact.children[1]?.removeAttribute("title");
  };
  box.style.removeProperty("--k2-name-room");
  for (const fact of more.querySelectorAll<HTMLElement>(".k2-ohead-fact[data-k2-cut]")) uncut(fact);
  if (!keep) {
    list?.style.removeProperty("min-height");
    for (const part of wraps) {
      part.style.removeProperty("min-height");
      part.style.removeProperty("-webkit-line-clamp");
    }
  }
  const width = (element: Element | null | undefined) => element?.getBoundingClientRect().width ?? 0;
  // the whole words on one line, also of an element that cuts or wraps them
  const words = (element: HTMLElement | null) => {
    if (!element?.firstChild) return 0;
    const range = document.createRange();
    range.selectNodeContents(element);
    const wraps = getComputedStyle(element).whiteSpace !== "nowrap";
    const lines = wraps ? [...range.getClientRects()].map((line) => line.width) : [range.getBoundingClientRect().width];
    const whole = lines.reduce((sum, line) => sum + line, 0) + 5 * Math.max(0, lines.length - 1);
    return Math.ceil(Math.max(whole, element.scrollWidth > element.clientWidth ? element.scrollWidth : 0));
  };
  const style = getComputedStyle(row);
  const gap = Number.parseFloat(style.columnGap) || 0;
  const start = Number.parseFloat(style.paddingLeft) || 0;
  const end = width(row) - (Number.parseFloat(style.paddingRight) || 0);
  const deeds = row.querySelector(":scope > .k2-ohead-end");
  // the sign and the kinds, each with the gap beside it
  const beside = [...row.children]
    .filter((part) => part !== box && part !== deeds && part.getClientRects().length > 0)
    .reduce((sum, part) => sum + width(part) + gap, 0);
  const meta = box.querySelector<HTMLElement>(":scope > .k2-ohead-meta");
  const quiet = words(meta);

  // The facts as v2.css draws them beside the name: each as wide as its value or its label with its hint, 32 px apart,
  // 20 px after the name and 32 px before the deeds.
  const facts = [...more.querySelectorAll<HTMLElement>(".k2-ohead-facts > .k2-ohead-fact")].filter(
    (fact) => fact.getClientRects().length > 0,
  );
  const gaps = 32 * Math.max(0, facts.length - 1);
  const sizes = facts.map((fact) => Math.ceil(Math.max(width(fact.children[1]), width(fact.children[0]) + width(fact.children[2]))));
  const all = sizes.reduce((sum, size) => sum + size, gaps);
  const before = start + beside;
  const called = Math.max(words(name), quiet);
  // a label and its hint never give way, and a value keeps 40 px
  const least = (fact: HTMLElement) => Math.ceil(width(fact.children[0]) + width(fact.children[2]));
  const cutTo = (fact: HTMLElement, size: number) => {
    fact.setAttribute("data-k2-cut", "");
    fact.style.maxWidth = `min(100%, ${size}px)`;
    const value = fact.children[1];
    if (value instanceof HTMLElement) value.title = value.textContent ?? "";
  };
  const stood = keep === true && more.hasAttribute("data-k2-beside");
  let fits = wide && facts.length > 0 && !keep && before + called + 20 + all <= end - (deeds ? width(deeds) + 32 : 0);
  let nameRoom = called;
  if (wide && facts.length > 0 && stood) {
    // as close as 8 px to the deeds or the head's end, before any word gives way
    const room = (deeds ? end - width(deeds) : width(row)) - 8 - before - 20 - gaps;
    const floors = facts.map((fact) => Math.max(40, least(fact)));
    const at = (most: number) => sizes.map((size, index) => Math.min(size, Math.max(most, floors[index]!)));
    const sum = (most: number) => at(most).reduce((total, size) => total + size, Math.min(called, most));
    let most = Math.ceil(Math.max(called, ...sizes));
    while (most > 40 && sum(most) > room) most -= 1;
    // only deeds that grew a lot leave less than that: then the facts go to the white row
    fits = sum(most) <= room;
    if (fits) {
      nameRoom = Math.min(called, most);
      at(most).forEach((size, index) => {
        if (size < sizes[index]!) cutTo(facts[index]!, size);
      });
      if (nameRoom < called) box.style.setProperty("--k2-name-room", `${nameRoom}px`);
    }
  }
  if (fits) more.style.setProperty("--k2-facts-x", `${before + nameRoom + 20}px`);
  more.toggleAttribute("data-k2-beside", fits);
  // the white row keeps the height it was given: its facts take no further line, and leave none
  if (line && list && facts.length > 0 && !fits && !stood) {
    const height = () => line.getBoundingClientRect().height;
    if (keep === false) {
      line.style.setProperty("--k2-line-h", `${height()}px`);
      list.style.minHeight = `${list.getBoundingClientRect().height}px`;
    }
    const given = Number.parseFloat(line.style.getPropertyValue("--k2-line-h")) + 0.5;
    if (keep && height() > given) {
      const whole = facts.map((fact) => width(fact));
      const floors = facts.map((fact) => least(fact) + 52);
      const shorten = (most: number) =>
        facts.forEach((fact, index) => {
          const size = Math.max(most, floors[index]!);
          if (size < whole[index]!) cutTo(fact, size);
          else uncut(fact);
        });
      // the most that fits, by halves
      let low = 40;
      let high = Math.ceil(Math.max(...whole));
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        shorten(middle);
        if (height() > given) high = middle;
        else low = middle;
      }
      shorten(low);
      // the deeds beside them need the further line, not the facts
      if (height() > given) facts.forEach(uncut);
    }
  }
  // a split that is all the column holds beside the facts: its panes scroll on their own while no white row stands over
  // them (`splitOnly`, layout.tsx)
  const column = head.closest('[data-slot="head"]')?.parentElement;
  if (column?.hasAttribute("data-split-facts")) column.toggleAttribute("data-split-only", fits);

  const room = end - start - beside - (deeds ? width(deeds) + gap : 0);
  const over = meta !== null && quiet > Math.min(room, fits ? nameRoom : room) + 1;
  // a tooltip once written follows the words, also where they have room again
  if (meta && (over || meta.title)) meta.title = meta.textContent ?? "";
  // what stands whole in the white row of the phone stays there, and nothing comes to it, while `keep` holds
  const long = keep ? head.hasAttribute("data-k2-long") : over && !wide;
  if (long && meta) head.setAttribute("data-k2-long", meta.querySelector("a, button") ? "link" : "");
  else head.removeAttribute("data-k2-long");
  // read after the quiet line went: without it the name has two lines
  const cut = keep
    ? Boolean(wholeName?.textContent)
    : !wide && (name.scrollWidth > name.clientWidth + 1 || name.scrollHeight > name.clientHeight + 8);
  more.toggleAttribute("data-k2-whole", cut || long);
  const write = (place: HTMLElement | null, text: string) => {
    if (place && place.textContent !== text) place.textContent = text;
  };
  write(wholeName, cut ? (name.textContent ?? "") : "");
  write(wholeLine, long ? (meta?.textContent ?? "") : "");
  // and keeps its lines
  if (keep === false && !wide)
    for (const part of wraps) {
      const high = part.getBoundingClientRect().height;
      if (high === 0) continue;
      part.style.minHeight = `${high}px`;
      part.style.setProperty(
        "-webkit-line-clamp",
        `${Math.max(1, Math.round(high / Number.parseFloat(getComputedStyle(part).lineHeight)))}`,
      );
    }
  return nameRoom < called || facts.some((fact) => fact.hasAttribute("data-k2-cut"));
}
