import { createContext } from "solid-js";
import { type FoldParts, foldable, measureBar } from "./fold-measure";
import type { MenuEntry, MenuItem } from "./menu";
import { wordsOf } from "./words";

/** Whether a part is made in the start of a `Bar`: a `RecordHead` there is the identity in a head's line. */
export const InBarStart = createContext(false);

/**
 * `Tabs` made in the start of a `Bar` say that they stand there (the function returns their leaving): a bar with only
 * tabs and no end is then measured too, so its page no longer draws them as before a fold (v2.css).
 */
export const BarTabs = createContext<(() => () => void) | undefined>(undefined);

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
 * (`data-k2-fitted`). The page's script does the same before the first paint (fold-prepaint.ts, with fold-measure.ts),
 * so the live fold finds the bar as it will keep it. A bar that fits is never changed. The buttons that stay keep their
 * order, so the keyboard reads the bar as the eye does. Each entry of the menu presses its button (a link entry
 * leads where the link leads), so the button's deed, address and state stay the one truth.
 */

export type FoldShow = (entries: MenuItem[], host: HTMLElement | undefined) => void;

const barParts: FoldParts = { start: ":scope > .k2-bar-start", end: ":scope > .k2-bar-end" };

type Watched = {
  bar: HTMLElement;
  parts: FoldParts;
  show: FoldShow;
  folded: HTMLElement[];
  /** What the menu shows now, as words and states: it is drawn again when they or the folded buttons change. */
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

/** What stands after the "…" that takes the folded buttons without folding itself (fold-measure.ts). */
const neverFolds = '[data-variant="primary"], [data-floats], [data-closes], [aria-haspopup]';
/** Whether a part is listed in the "…": a button of `foldable`, or the menu of an action with further choices. */
const folds = (part: Element) => part.matches(foldable) || submenus.has(part);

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
    // a red button is a red entry
    danger: control.hasAttribute("data-danger") || undefined,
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
  const drawn = list.map(({ first, kept, parts, bar }) => {
    if ((!first && !kept) || !parts.name) return;
    const name = bar.querySelector<HTMLElement>(parts.name);
    if (!name) return;
    // Folding can free a line of metadata as well as a line of the title.
    const height = first ? { name: name.getBoundingClientRect().height, bar: bar.getBoundingClientRect().height } : undefined;
    return { name, height, width: bar.clientWidth, words: name.parentElement?.textContent ?? "" };
  });
  for (const entry of list) entry.bar.setAttribute("data-k2-measuring", "");
  const found = list.map((entry, index) => measureBar(entry.bar, entry.parts, entry.parts === barParts, mores[index] ?? 0));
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
    const before = drawn[index];
    if (before?.height) {
      before.name.style.minHeight = `${before.height.name}px`;
      entry.bar.style.setProperty("--k2-drawn-height", `${before.height.bar}px`);
      entry.kept = { width: before.width, words: before.words };
    } else if (before && entry.kept && (entry.kept.width !== before.width || entry.kept.words !== before.words)) {
      before.name.style.removeProperty("min-height");
      entry.bar.style.removeProperty("--k2-drawn-height");
      entry.kept = undefined;
    }
    entry.first = false;
    // the words, the keycaps or the state of a button may have changed while it stayed folded
    const listed = next.filter(folds);
    const entries = listed.map(entryOf);
    const shown = JSON.stringify([
      host ? 1 : 0,
      entries.map(({ label, icon, disabled, checked, danger, href, page }, at) => [
        label,
        icon,
        disabled,
        checked,
        danger,
        href,
        page,
        listed[at]!.querySelector(".k2-kbd")?.textContent,
      ]),
    ]);
    // and other buttons may stand for them: an app that drew its deeds again with the same words has new ones, which the
    // entries must press, not the detached ones they were made from
    if (shown !== entry.shown || !same) {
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
  handTwin();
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

// The primary's twin (`Button floats`) leaves a head on the phone where the workspace's floating button stands for it
// (v2.css). One that held the focus and is no longer drawn hands it to its head's "…", as a button that folds does.
// The browser may take the focus away before any event says the page narrowed, so the twin that last had the focus is
// kept, and after the new layout a focus that fell from it to the page or to what holds it goes to the "…".
let twin: HTMLElement | undefined;
let watchingTwin = false;
const handTwin = () => {
  const gone = twin;
  if (!gone || gone.getClientRects().length > 0) return;
  twin = undefined;
  const active = document.activeElement;
  if (active && active !== gone && active !== document.body && !active.contains(gone)) return;
  const entry = [...watched].find((one) => one.bar.contains(gone));
  if (!entry) return;
  [...entry.bar.querySelectorAll<HTMLElement>(`${entry.parts.end} [aria-haspopup]`)]
    // a menu that is itself the twin (an action with `items`) is no "…"
    .filter((more) => !more.matches("[data-floats]") && more.getClientRects().length > 0)
    .at(-1)
    ?.focus();
};
const watchTwin = () => {
  if (watchingTwin || typeof document === "undefined") return;
  watchingTwin = true;
  document.addEventListener("focusin", (event) => {
    const target = event.target;
    if (target instanceof HTMLElement && target.matches("[data-floats]")) twin = target;
    // the focus moved on, not back to what holds the twin
    else if (twin && !(target instanceof Node && target.contains(twin))) twin = undefined;
  });
  // a twin left while it is still drawn was left on purpose (a click on the page)
  document.addEventListener("focusout", (event) => {
    if (event.target === twin && twin.getClientRects().length > 0) twin = undefined;
  });
  // after the layout of a new width; a bar's own fold pass checks too (`fold`)
  matchMedia("not all and (min-width: 1024px)").addEventListener("change", () => requestAnimationFrame(handTwin));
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
  "data-danger",
  "href",
  "data-filled",
  "data-overlay",
  // a record's head that condenses folds every deed but its primary (record-head-condense.ts)
  "data-k2-fold-all",
];

/**
 * Folds the watched bar around `part` at once, as the page's script does before the first paint once the bar's tabs
 * have taken their room (fold-prepaint.ts): the bar's least counts its "Mehr" as it now stands. Returns whether a bar
 * folded.
 */
export const refold = (part: Element): boolean => {
  const entry = byElement.get(part.closest('[data-k2-part="Bar"]') ?? part);
  if (!entry) return false;
  due.delete(entry);
  fold([entry]);
  return true;
};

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
  watchTwin();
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
  // New sibling panes and hosted menus can finish mounting after the first synchronous measurement.
  // Read their final widths once before paint, without waiting for the resize observer's next frame.
  if (!served) queueMicrotask(() => refold(bar));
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
