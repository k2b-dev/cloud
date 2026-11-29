import { foldable, measureBar, neverFolds } from "./fold-measure";
import type { MenuEntry, MenuItem } from "./menu";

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
 * One pass reads every watched bar with its parts at their whole width (`data-k2-measuring`, set and taken away again
 * before the browser paints; the measuring is `measureBar`, fold-measure.ts), then marks the buttons that fold
 * (`data-k2-folded`: out of sight, out of the tab order and out of the accessibility tree) and the bar as measured
 * (`data-k2-fitted`). The page's own script did the same before the first paint (`prepaint`), so the fold starts from
 * what it marked and the live page keeps the server's page. A bar that fits is never changed. The buttons that stay keep
 * their order, so the keyboard reads the bar as the eye does. Each entry of the menu presses its button (a link entry
 * leads where the link leads), so the button's deed, address and state stay the one truth.
 */

export type FoldShow = (entries: MenuItem[], host: HTMLElement | undefined) => void;

type Watched = {
  bar: HTMLElement;
  show: FoldShow;
  folded: HTMLElement[];
  /** What the menu shows now, as words and states: it is drawn again only when they change. */
  shown: string;
};

/**
 * The entries of a menu made from an `Action` with `items`: it folds like a button and is then a submenu entry of the
 * "…", with these entries.
 */
export const submenus = new WeakMap<Element, () => readonly MenuEntry[]>();

export { foldable } from "./fold-measure";

/** Whether a part is listed in the "…": a button that folds, or an action with further choices (a submenu). */
const folds = (part: Element) => part.matches(foldable) || part.hasAttribute("data-k2-submenu");

/** The name a person hears for a button: its own words or label, and what `about` adds to it. */
const nameOf = (control: HTMLElement): string => {
  const own = control.querySelector(":scope > .k2-btn-label")?.textContent?.trim() || control.getAttribute("aria-label") || "";
  const about = (control.getAttribute("aria-labelledby") ?? "")
    .split(/\s+/)
    .filter((id) => id && id !== control.id)
    .map((id) => document.getElementById(id)?.textContent?.trim() ?? "")
    .filter(Boolean);
  return [own || control.textContent?.trim() || "", ...about].join(" ");
};

const entryOf = (control: HTMLElement): MenuItem => {
  const pressed = control.getAttribute("aria-pressed");
  // the symbol before the words, not the chevron of `forward` or `menu` after them
  const lead = control.firstElementChild?.matches(".k2-icon") ? control.firstElementChild.getAttribute("data-name") : null;
  // a disabled link is an anchor without an address (`Button`): it stays a link entry, which then leads nowhere
  const href = control instanceof HTMLAnchorElement ? (control.getAttribute("href") ?? "") : null;
  const entry: MenuItem = {
    label: nameOf(control),
    icon: lead ?? undefined,
    disabled: control.matches(':disabled, [aria-disabled="true"], [aria-busy="true"]') || undefined,
    checked: pressed === null ? undefined : pressed === "true",
  };
  // an action with further choices is a submenu with them
  const items = submenus.get(control)?.();
  if (items) return { label: entry.label, icon: entry.icon, disabled: entry.disabled, items };
  // a link stays a link: a click with Ctrl or the middle button opens its page beside, a plain one goes as it goes
  return href !== null ? { ...entry, href, onNavigate: () => control.click() } : { ...entry, onClick: () => control.click() };
};

/** Measures the given bars in one pass: all writes, then all reads, then all writes again. */
const fold = (bars: Iterable<Watched>) => {
  const list = [...bars].filter((entry) => entry.bar.isConnected);
  // the tabs' "Mehr" as it stands now: while measured the start shows every tab and no "Mehr"
  const mores = list.map(
    (entry) => entry.bar.querySelector<HTMLElement>(":scope > .k2-bar-start .k2-tab[data-k2-more]")?.getBoundingClientRect().width ?? 0,
  );
  for (const entry of list) entry.bar.setAttribute("data-k2-measuring", "");
  const found = list.map((entry, index) => measureBar(entry.bar, mores[index] ?? 0));
  for (const entry of list) entry.bar.removeAttribute("data-k2-measuring");
  list.forEach((entry, index) => {
    const { folded: next, host, least: quietLeast } = found[index]!;
    // the quiet toolbar's least for its column (v2.css); without one the column keeps the symbol's room
    if (quietLeast === undefined) entry.bar.style.removeProperty("--k2-quiet-least");
    else entry.bar.style.setProperty("--k2-quiet-least", `${Math.ceil(quietLeast)}px`);
    const same = next.length === entry.folded.length && next.every((control, at) => control === entry.folded[at]);
    // a button that folds while it has the focus hands it to the "…" that now holds it, once that is drawn
    const focused = next.find((control) => control === document.activeElement && !entry.folded.includes(control));
    // the bar's own "…" that holds the focus and goes (every button has room again) hands it to the last button
    const leaving =
      next.length === 0 && !!entry.bar.querySelector(":scope > .k2-bar-end > .k2-bar-fold:not([hidden])")?.contains(document.activeElement);
    if (!same) {
      for (const control of entry.folded) if (!next.includes(control)) control.removeAttribute("data-k2-folded");
      for (const control of next) control.setAttribute("data-k2-folded", "");
      entry.folded = next;
    }
    entry.bar.setAttribute("data-k2-fitted", "");
    // the words or the state of a button may have changed while it stayed folded
    const entries = next.filter(folds).map(entryOf);
    const shown = JSON.stringify([
      host ? 1 : 0,
      entries.map(({ label, icon, disabled, checked, href }) => [label, icon, disabled, checked, href]),
    ]);
    if (shown !== entry.shown) {
      entry.shown = shown;
      entry.show(entries, host);
    }
    if (focused) (host ?? entry.bar.querySelector<HTMLElement>(":scope > .k2-bar-end > .k2-bar-fold .k2-btn"))?.focus();
    // once the "…" is gone (it goes with the update that `show` starts), the focus would fall to the page
    if (leaving)
      queueMicrotask(() => {
        // the "…" stays in the page, hidden, once nothing folds
        if (entry.bar.querySelector(":scope > .k2-bar-end > .k2-bar-fold:not([hidden])")?.contains(document.activeElement)) return;
        [...entry.bar.querySelectorAll<HTMLElement>(`:scope > .k2-bar-end :is(${foldable})`)]
          .filter((control) => !control.closest(`.k2-bar-fold, ${neverFolds}`) && control.getClientRects().length > 0)
          .at(-1)
          ?.focus();
      });
  });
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
    for (const entry of watched) later(entry);
  });
};

/** The states of a button that its menu entry shows; and a head search's words and overlay, which set its room in the row. */
const states = ["disabled", "aria-disabled", "aria-pressed", "aria-label", "aria-busy", "href", "data-filled", "data-overlay"];

export type Fold = {
  /** Stops watching and gives every folded button back. */
  stop: () => void;
  /** An icon-only menu of the end offers to take the folded buttons; returns the function that takes the offer back. */
  offer: (trigger: HTMLElement) => () => void;
};

/**
 * Watches one bar from its first moment in the browser: its size, the size of its end, and the words, buttons and
 * states in it.
 */
export const watchFold = (bar: HTMLElement, show: FoldShow): Fold => {
  // what the page's script folded before the first paint (fold-measure.ts) is where the fold starts from, so the first
  // measure takes back what no longer folds
  const entry: Watched = {
    bar,
    show,
    folded: [...bar.querySelectorAll<HTMLElement>(":scope > .k2-bar-end [data-k2-folded]")].filter(
      (part) => part.closest(".k2-bar") === bar,
    ),
    shown: "",
  };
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
  const ends = () => bar.querySelector(":scope > .k2-bar-end");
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
    // the menu that offers itself carries `data-k2-offers` (fold-measure.ts); its coming and going is measured again
    offer: () => {
      later(entry);
      return () => later(entry);
    },
  };
};
