import { createContext } from "solid-js";
import type { MenuEntry, MenuItem } from "./menu";
import { wordsOf } from "./words";

/** Whether a part is made in the start of a `Bar`: a `RecordHead` there is the identity in a head's line. */
export const InBarStart = createContext(false);

/**
 * The fold of a bar's end: the buttons of the end that do not fit beside the whole start move into a menu "…" at the
 * end, in their order, the last first. The start keeps its whole width while a button can still fold; only then does
 * it shorten, down to its least (the stylesheet's: the name at its least width, or the open tab and "Mehr"), never to
 * nothing. The primary action, the head's twin of the floating button (`[data-floats]`), a closing ×
 * (`[data-closes]`), a menu, a search and anything that is no button never fold.
 *
 * Where the end already ends with a menu "…" of its own (an icon-only `Menu` that offered itself, see `Menu`), the
 * folded buttons are that menu's first section: no second "…" stands beside it. Otherwise the bar shows its own.
 *
 * The browser measures, the server cannot: one pass reads every watched bar with its parts at their whole width
 * (`data-k2-measuring`, set and taken away again before the browser paints), then marks the buttons that fold
 * (`data-k2-folded`: out of sight, out of the tab order and out of the accessibility tree) and the bar as measured
 * (`data-k2-fitted`). Before that, on the server's page, the start keeps its least and the end cuts what it has no
 * room for; so at load only buttons turn into "…". A bar that fits is never changed. The buttons that stay keep their
 * order, so the keyboard reads the bar as the eye does. Each entry of the menu presses its button (a link entry
 * leads where the link leads), so the button's deed, address and state stay the one truth.
 */

export type FoldShow = (entries: MenuItem[], host: HTMLElement | undefined) => void;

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
const barParts: FoldParts = { start: ":scope > .k2-bar-start", end: ":scope > .k2-bar-end" };

type Watched = {
  bar: HTMLElement;
  parts: FoldParts;
  show: FoldShow;
  folded: HTMLElement[];
  /** What the menu shows now, as words and states: it is drawn again only when they change. */
  shown: string;
  /** The icon-only menus of the end that can take the folded buttons as their first section. */
  hosts: Set<HTMLElement>;
  /** Drawn by the server and not measured yet: the page shows the row as the server drew it. */
  first: boolean;
  /** The row's width and the name's words while the name keeps the height the server drew it in (`parts.name`). */
  kept?: { width: number; words: string };
  /** The width of the start's "Mehr" when it last stood, in its language: its least counts it so while all tabs have room. */
  more?: { width: number; lang: string };
};

/**
 * The entries of a menu made from an `Action` with `items`: it folds like a button and is then a submenu entry of the
 * "…", with these entries.
 */
export const submenus = new WeakMap<Element, () => readonly MenuEntry[]>();

/** The buttons a bar may fold into "…"; the one list for the fold and for `measureV2Layout`. */
export const foldable =
  '.k2-btn:not([data-variant="primary"], [data-floats], [data-closes], [aria-haspopup], [popover]), :is(button, a).k2-chip:not([popover])';
/**
 * The people a head shows (an `Avatar` or its stack that is no button and no link) and a trend at the end (a `Spark`,
 * such as a status row's 30 days): they give way with the buttons, in their place in the end, but have no deed, so the
 * "…" lists nothing for them.
 */
const givesWay = ":is(.k2-av, .k2-avs):not(button, a), .k2-spark";
/** What gives way before the start's words are cut, whatever stands after it: a trend has no words to lose. */
const yieldsFirst = ".k2-spark";
/**
 * What stands after the "…" that takes the folded buttons without folding itself: a closing ×, the primary, a menu
 * of its own (a symbol such as "Ansicht", or words such as "Filter"). A "…" that offers itself is no such menu.
 */
const neverFolds = '[data-variant="primary"], [data-floats], [data-closes], [aria-haspopup]';
/** Whether a part folds: a button of `foldable`, or the menu of an action with further choices (`submenus`). */
const folds = (part: Element) => part.matches(foldable) || submenus.has(part);

/**
 * The parts of an element as laid out in its row: a wrapper of `display: contents` (an island) is looked through; the
 * bar's own "…", a popup (`[popover]`, also while it is open) and whatever stands out of the flow are left out.
 */
const laidOut = (element: Element): HTMLElement[] =>
  [...element.children].flatMap((child) => {
    if (!(child instanceof HTMLElement) || child.classList.contains("k2-bar-fold") || child.hasAttribute("popover")) return [];
    const style = getComputedStyle(child);
    // an island (`display: contents`) and a line of things (`Inline`, the chips of a status row) are looked through
    if (style.display === "contents" || child.classList.contains("k2-inline")) return laidOut(child);
    return style.position === "absolute" || style.position === "fixed" ? [] : [child];
  });

const entryOf = (control: HTMLElement): MenuItem => {
  const pressed = control.getAttribute("aria-pressed");
  const current = control.getAttribute("aria-current");
  // the symbol before the words, not the chevron of `forward` or `menu` after them
  const lead = control.firstElementChild?.matches(".k2-icon") ? control.firstElementChild.getAttribute("data-name") : null;
  // a disabled link is an anchor without an address (`Button`): it stays a link entry, which then leads nowhere
  const href = control instanceof HTMLAnchorElement ? (control.getAttribute("href") ?? "") : null;
  // the button's keycaps at the entry's end, copied when drawn from those it holds then: a copy holds both keyboards,
  // and the page's keyboard shows one of them
  const entry: MenuItem = {
    label: wordsOf(control),
    keys: control.querySelector(".k2-kbd") ? { Caps: () => control.querySelector(".k2-kbd")?.cloneNode(true) } : undefined,
    icon: lead ?? undefined,
    disabled: control.matches(':disabled, [aria-disabled="true"], [aria-busy="true"]') || undefined,
    checked: pressed === null || href !== null ? undefined : pressed === "true",
  };
  // an action with further choices is a submenu with them
  const items = submenus.get(control)?.();
  if (items) return { label: entry.label, icon: entry.icon, disabled: entry.disabled, items };
  // A link stays a link: a click with Ctrl or the middle button opens its page beside, a plain one goes as it goes.
  // One that is on (a pressed `Chip` with `href` is `aria-current`) is the entry of the page that is open: a tick
  // would take its address.
  const page = (current !== null && current !== "false") || pressed === "true" || undefined;
  return href !== null ? { ...entry, href, page, onNavigate: () => control.click() } : { ...entry, onClick: () => control.click() };
};

/** What one bar folds, the "…" that takes it, and the least of a quiet toolbar in its row (`--k2-quiet-least`). */
type Found = {
  folded: HTMLElement[];
  host: HTMLElement | undefined;
  away?: boolean;
  least?: number;
  /** False where the fold read no least for a toolbar in the bar's row: the bar keeps its cut (`data-k2-fitted`). */
  fitted?: boolean;
};

/**
 * The least a bar's start gives way to: its open tab with "Mehr" beside it (a start of tabs; "Mehr" as wide as it
 * stood, else about as wide as the open tab and never narrower than two controls), else all of it.
 */
const least = (start: HTMLElement | null, more: number, control: number) => {
  if (!start) return 0;
  const nav = start.querySelector<HTMLElement>(".k2-tabs-nav");
  const open = nav?.querySelector<HTMLElement>(':scope > .k2-tabs > .k2-tab[aria-current="page"]');
  if (!nav || !open) return start.getBoundingClientRect().width;
  const width = open.getBoundingClientRect().width;
  return width + (Number.parseFloat(getComputedStyle(nav).columnGap) || 0) + (more || Math.max(width, 2 * control));
};

/** What one bar folds, read while it is measured: the buttons from the end, until the end fits beside the whole start. */
const measure = (entry: Watched, tabsMore: number): Found => {
  const { bar, parts } = entry;
  // a record's head counts only the parts it draws (on the phone its line is the deeds at the way back's end alone)
  const starts = [...bar.querySelectorAll<HTMLElement>(parts.start)].filter(
    (part) => parts === barParts || part.getClientRects().length > 0,
  );
  const start = starts[0] ?? null;
  const end = bar.querySelector<HTMLElement>(parts.end);
  const style = getComputedStyle(bar);
  // A pane's toolbar that the head's bar holds in its own row (`Pane`'s head block, wide or beside a head of actions
  // only) shares the room with the end: it counts at the width v2.css gives it while measured. A toolbar with filters
  // (wide) counts whole, so the end's buttons fold before it gives way; a quiet one (the head's row) counts at its least,
  // its filter button's symbol, so it gives way first. Below the head's row it takes none of it.
  const toolbar = bar.querySelector<HTMLElement>(':scope > [data-slot="status"] > :is(.k2-fbar, .k2-bar)');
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
  if ((!end && parts !== barParts) || style.flexWrap !== "nowrap" || start?.querySelector(".k2-record-name"))
    return { folded: [], host: undefined, fitted: !inRow };
  const room = bar.clientWidth - (Number.parseFloat(style.paddingLeft) || 0) - (Number.parseFloat(style.paddingRight) || 0);
  const gap = Number.parseFloat(style.columnGap) || 0;
  const endStyle = end ? getComputedStyle(end) : undefined;
  const endGap = Number.parseFloat(endStyle?.columnGap ?? "") || 0;
  // the end's room for the rings of its buttons (v2.css: 4 px inside its cut, the one at the far edge outside the bar)
  const rings =
    (Number.parseFloat(endStyle?.paddingLeft ?? "") || 0) +
    (Number.parseFloat(endStyle?.paddingRight ?? "") || 0) +
    (Number.parseFloat(endStyle?.marginRight ?? "") || 0);
  const controls = end ? laidOut(end).filter((control) => control.getClientRects().length > 0) : [];
  // the room a part takes in the row: a head's search open over its neighbours takes its 36 px place, not its field
  // (its negative margins). A positive margin is never counted: an `auto` one, such as the way out of a selection at
  // the bar's end, reads back as the free room itself, and counting it folds the bar, frees room and unfolds it again
  const widths = controls.map((control) => {
    const own = getComputedStyle(control);
    const pulled = Math.min(0, Number.parseFloat(own.marginLeft) || 0) + Math.min(0, Number.parseFloat(own.marginRight) || 0);
    return control.getBoundingClientRect().width + pulled;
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
  const gaps = controls.map((control, index) => {
    if (index === 0) return 0;
    const parent = control.parentElement;
    return parent && parent === controls[index - 1]!.parentElement && parent !== end
      ? Number.parseFloat(getComputedStyle(parent).columnGap) || 0
      : endGap;
  });
  // the end's last "…" menu, after which stand only parts that never fold (a closing ×, the primary, a menu of its
  // own), takes the folded buttons: nothing new stands beside it, and nothing after the ×
  const last = [...controls].reverse().find((control) => entry.hosts.has(control) || submenus.has(control) || !control.matches(neverFolds));
  // A hosted "…" that has left the head for the host's bar (`Menu hosted`) takes them there: the host's "…" opens it
  // (`hostedMenus`), so the head draws no second one. It stands nowhere in the end, so it takes no room.
  const away = [...entry.hosts].find(
    (offered) => offered.hasAttribute("data-hosted") && !!end?.contains(offered) && offered.getClientRects().length === 0,
  );
  const host = away ?? (last && entry.hosts.has(last) ? last : undefined);
  const more = end?.querySelector<HTMLElement>(":scope > .k2-bar-fold .k2-btn");
  // the bar's own "…" is a button of the bar's own height for controls, as square as an icon button
  // before it is drawn, as wide as a control of the bar (`--k2-h-control`), not as low a chip as the end may hold
  const moreWidth = host
    ? 0
    : (more?.getBoundingClientRect().width ?? Math.max(control, ...controls.map((part) => part.getBoundingClientRect().height)));
  // A bar's start: its parts with the gap after each (the last one's before the end). A record's head: the room before
  // its deeds as laid out while measured (v2.css), so the sign's margins, the facts, every gap and the deeds' own margin
  // count as they stand; where it draws no start (the deeds at the way back's end on the phone), none.
  const startBox =
    parts === barParts
      ? starts.reduce((sum, part) => sum + part.getBoundingClientRect().width + gap, 0)
      : starts.length === 0 || !endBox
        ? 0
        : style.direction === "rtl"
          ? bar.getBoundingClientRect().right -
            (Number.parseFloat(style.borderRightWidth) || 0) -
            (Number.parseFloat(style.paddingRight) || 0) -
            endBox.right
          : endBox.left - bar.getBoundingClientRect().left - bar.clientLeft - (Number.parseFloat(style.paddingLeft) || 0);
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
  const name = parts.name ? bar.querySelector<HTMLElement>(parts.name) : null;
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
    const entry = folds(part);
    if (!entry && !part.matches(givesWay)) continue;
    folded.unshift(part);
    used -= widths[index]! + gaps[index]!;
    // the "…" comes with the first part that is listed in it
    if (entry && !folded.slice(1).some((other) => folds(other)) && moreWidth) used += moreWidth + endGap;
  }
  // The quiet toolbar's later steps, measured against the start's least (its open tab and "Mehr"): while the other tabs
  // can still give way it keeps the quick filter and the count; then the count goes, then "Ansicht" or the quick filter
  // into the "…", then the other, and last the filter's symbol into the "…" (each with its entries one level further
  // in). v2.css takes the toolbar's column away once its symbol went.
  let keep = quiet ? steps.count : 0;
  if (quiet) {
    const atLeast = () => used - (start ? start.getBoundingClientRect().width : 0) + least(start, tabsMore, control);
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
  if (saved <= 0 && !steppedDown) return { folded: [], host: undefined, least: quiet ? steps.count : held };
  // in the end's order, as the keyboard reads it
  folded.sort((a, b) => controls.indexOf(a) - controls.indexOf(b));
  // a "…" takes only what it lists: people who gave way alone leave it as it is
  const listed = folded.some(folds);
  return { folded, host: listed ? host : undefined, away: listed && host !== undefined && host === away, least: quiet ? keep : held };
};

/** Measures the given bars in one pass: all writes, then all reads, then all writes again. */
const fold = (bars: Iterable<Watched>) => {
  const all = [...bars].filter((entry) => entry.bar.isConnected);
  // A bar inside another bar of this pass (a status row in the head's row) is measured after it, in a pass of its own:
  // while the outer bar is measured, v2.css lays the inner one out at its whole width, which is not its room.
  const inner = all.filter((entry) => all.some((other) => other !== entry && other.bar.contains(entry.bar)));
  const list = all.filter((entry) => !inner.includes(entry));
  // the tabs' "Mehr" as it stands now (while measured the start shows every tab and no "Mehr"), else as it last stood:
  // a least that a "Mehr" once drawn exceeds would join a row, draw it, leave the row, lose it and join it again. It
  // counts in the language it was drawn in (a late font forgets it, `watchFonts`)
  const mores = list.map((entry) => {
    const lang = entry.bar.closest("[lang]")?.getAttribute("lang") ?? "";
    const now = entry.bar.querySelector<HTMLElement>(`${entry.parts.start} .k2-tab[data-k2-more]`)?.getBoundingClientRect().width;
    if (now) entry.more = { width: now, lang };
    return entry.more?.lang === lang ? entry.more.width : 0;
  });
  // A name of more lines that the server drew keeps the height it had on that page (before any fold) while the row
  // keeps its width and the name its words: a fold that frees room for a line less never moves what stands below (no
  // layout shift). A new width or new words let it go. A row made in the browser is measured before it is first
  // painted, so it keeps nothing.
  const names = list.map((entry) => (entry.parts.name ? entry.bar.querySelector<HTMLElement>(entry.parts.name) : null));
  const drawn = list.map((entry, index) => (entry.first ? names[index]?.getBoundingClientRect().height : undefined));
  const widths = list.map((entry) => entry.bar.clientWidth);
  const words = names.map((name) => name?.textContent ?? "");
  for (const entry of list) entry.bar.setAttribute("data-k2-measuring", "");
  const found = list.map((entry, index) => measure(entry, mores[index] ?? 0));
  for (const entry of list) entry.bar.removeAttribute("data-k2-measuring");
  list.forEach((entry, index) => {
    const { folded: next, host, away = false, least: quietLeast, fitted = true } = found[index]!;
    // the quiet toolbar's least for its column (v2.css); without one the column keeps the symbol's room
    if (quietLeast === undefined) entry.bar.style.removeProperty("--k2-quiet-least");
    else entry.bar.style.setProperty("--k2-quiet-least", `${Math.ceil(quietLeast)}px`);
    const same = next.length === entry.folded.length && next.every((control, at) => control === entry.folded[at]);
    // a button that folds while it has the focus hands it to the "…" that now holds it, once that is drawn
    const focused = next.find((control) => control === document.activeElement && !entry.folded.includes(control));
    // the bar's own "…" that holds the focus and goes (every button has room again) hands it to the last button
    const own = () => entry.bar.querySelector<HTMLElement>(`${entry.parts.end} > .k2-bar-fold`);
    const leaving = next.length === 0 && !!own()?.contains(document.activeElement);
    if (!same) {
      for (const control of entry.folded) if (!next.includes(control)) control.removeAttribute("data-k2-folded");
      for (const control of next) control.setAttribute("data-k2-folded", "");
      entry.folded = next;
    }
    entry.bar.toggleAttribute("data-k2-fitted", fitted);
    const name = names[index];
    const height = drawn[index];
    if (name && height !== undefined) {
      name.style.minHeight = `${height}px`;
      entry.kept = { width: widths[index]!, words: words[index]! };
    } else if (name && entry.kept && (entry.kept.width !== widths[index] || entry.kept.words !== words[index])) {
      name.style.removeProperty("min-height");
      entry.kept = undefined;
    }
    entry.first = false;
    // the words, the keycaps or the state of a button may have changed while it stayed folded
    const listed = next.filter(folds);
    const entries = listed.map(entryOf);
    const shown = JSON.stringify([
      host ? 1 : 0,
      entries.map(({ label, icon, disabled, checked, href, page }, at) => [
        label,
        icon,
        disabled,
        checked,
        href,
        page,
        listed[at]!.querySelector(".k2-kbd")?.textContent,
      ]),
    ]);
    if (shown !== entry.shown) {
      entry.shown = shown;
      entry.show(entries, host);
    }
    // the menu that holds the folded buttons says so, for a twin of a folded button to find it (pane-head-scroll.ts)
    for (const offered of entry.hosts) offered.toggleAttribute("data-k2-fold-host", offered === host);
    // a "…" that has left the head takes no focus: the host's own "…" that stands for it does (`data-k2-host-menu-button`)
    const takes = away ? document.querySelector<HTMLElement>("[data-k2-host-menu-button]") : host;
    if (focused) (takes ?? own()?.querySelector<HTMLElement>(".k2-btn"))?.focus();
    // once the "…" is gone (it goes with the update that `show` starts), the focus would fall to the page
    if (leaving)
      queueMicrotask(() => {
        if (own()?.contains(document.activeElement)) return;
        [...entry.bar.querySelectorAll<HTMLElement>(`${entry.parts.end} :is(${foldable})`)]
          .filter((control) => !control.closest(`.k2-bar-fold, ${neverFolds}`) && control.getClientRects().length > 0)
          .at(-1)
          ?.focus();
      });
  });
  if (inner.length > 0) fold(inner);
};

let sizes: ResizeObserver | undefined;
const byElement = new Map<Element, Watched>();
const watched = new Set<Watched>();
// The bars to measure in the next frame: once per frame, never inside an observer's own turn (WebKit reports a change
// there as a resize loop, as for `Tabs`); the next frame measures what the fold changed.
const due = new Set<Watched>();
const later = (entry: Watched) => {
  if (due.size === 0)
    requestAnimationFrame(() => {
      const list = [...due];
      due.clear();
      fold(list);
    });
  due.add(entry);
};
// a font that arrives late makes words wider without changing what the bar holds
let fonts = false;
const watchFonts = () => {
  if (fonts || typeof document === "undefined" || !document.fonts) return;
  fonts = true;
  document.fonts.addEventListener("loadingdone", () => {
    for (const entry of watched) {
      // a "Mehr" measured in the font before is no longer its width
      entry.more = undefined;
      later(entry);
    }
  });
};

/**
 * The states of a button that its menu entry shows, with what names it (`wordsOf`) on the button and inside it; and a
 * head search's words and overlay, which set its room in the row. The nodes `aria-labelledby` names outside the button
 * are not watched: that would take an observer on each of them, anywhere on the page, for a name that changes there
 * while its button stays folded, which v2 barely has (`about` names a row's title, which a new row brings anew). Nor is
 * `style`: inline styles change in every frame of a motion or a hover, and each change would start a fold; an inline
 * `display: none` is read when the entry is drawn, and v2 hides with `hidden` and `aria-hidden`.
 */
const states = [
  "disabled",
  "aria-disabled",
  "aria-pressed",
  "aria-label",
  "aria-labelledby",
  "title",
  "hidden",
  "aria-hidden",
  "alt",
  "aria-busy",
  "href",
  "data-filled",
  "data-overlay",
];

export type Fold = {
  /** Stops watching and gives every folded button back. */
  stop: () => void;
  /** An icon-only menu of the end offers to take the folded buttons; returns the function that takes the offer back. */
  offer: (trigger: HTMLElement) => () => void;
};

/**
 * Watches one bar from its first moment in the browser: its size, the size of its end, and the words, buttons and
 * states in it. `served`: the server drew it, and the page shows it before it is first measured.
 */
export const watchFold = (bar: HTMLElement, show: FoldShow, parts = barParts, served = false): Fold => {
  const entry: Watched = { bar, parts, show, folded: [], shown: "", hosts: new Set(), first: served };
  watched.add(entry);
  byElement.set(bar, entry);
  watchFonts();
  sizes ??= new ResizeObserver((changes) => {
    for (const change of changes) {
      const found = byElement.get(change.target);
      if (found) later(found);
    }
  });
  sizes.observe(bar);
  const ends = () => bar.querySelector(parts.end);
  let end = ends();
  if (end) {
    byElement.set(end, entry);
    sizes.observe(end);
  }
  // a button that comes or goes, words or a state that change, or an end that appears change what fits
  const content = new MutationObserver(() => {
    const now = ends();
    if (now !== end) {
      if (end) {
        sizes?.unobserve(end);
        byElement.delete(end);
      }
      end = now;
      if (end) {
        byElement.set(end, entry);
        sizes?.observe(end);
      }
    }
    later(entry);
  });
  content.observe(bar, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: states });
  fold([entry]);
  return {
    stop: () => {
      content.disconnect();
      sizes?.unobserve(bar);
      if (end) sizes?.unobserve(end);
      byElement.delete(bar);
      if (end) byElement.delete(end);
      watched.delete(entry);
      due.delete(entry);
      for (const control of entry.folded) control.removeAttribute("data-k2-folded");
    },
    offer: (trigger) => {
      entry.hosts.add(trigger);
      later(entry);
      return () => {
        entry.hosts.delete(trigger);
        later(entry);
      };
    },
  };
};
