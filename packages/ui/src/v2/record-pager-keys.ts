import { isComposingKey } from "@k2b/stdlib/browser";
import type { RecordPager } from "./record-pager";

// The keys of a record's pager (RecordPagerControls): loaded once a pager that takes keys stands in a browser, so a
// head without a pager, and the server, carry none of it.

/**
 * What an arrow key belongs to where it has the focus, rather than to the page: a field, a dialog, a menu, or a part that
 * moves with arrows itself (tabs, a choice, a slider, a grid, a tree, a grip). A pager never takes it there. v2's own
 * `Tabs` and `SegmentedControl` count by their part, also where they are links without a role: a person on a tab or a
 * value expects the arrows to move there, never to another record.
 */
const arrowOwner = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return null;
  const field = target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])");
  if (field) return field;
  return target.closest(
    "dialog, [role='dialog'], [role='alertdialog'], [role='menu'], [role='menubar'], [role='listbox'], [role='tablist'], [role='tab'], [role='radiogroup'], [role='slider'], [role='spinbutton'], [role='grid'], [role='treegrid'], [role='tree'], [role='toolbar'], [role='separator'], [role='combobox'], [data-k2-part='Tabs'], [data-k2-part='SegmentedControl']",
  );
};

/** The pagers that page with ← and →, and those beside their list with ↑ and ↓. Neither counts for the other. */
const COUNTED = ".k2-pager[data-keys='']";
const BESIDE = ".k2-pager[data-keys='beside']";

const isPage = (target: EventTarget | null) =>
  !(target instanceof Element) || target === document.body || target === document.documentElement;

const paneOf = (element: Element | null | undefined) => element?.closest("[data-k2-part='Pane']") ?? null;

/**
 * The record a key pressed on `target` belongs to: the nearest pane around it whose own head pages (a pager of a pane
 * inside it is that inner pane's).
 */
const recordOf = (target: Element) => {
  for (let pane = paneOf(target); pane; pane = paneOf(pane.parentElement))
    if ([...pane.querySelectorAll(COUNTED)].some((pager) => paneOf(pager) === pane)) return pane;
  return null;
};

/**
 * Whether a key pressed with the focus on `target` is this pager's: the focus is in its record, the nearest paged pane
 * around the focus, or on no part at all (the page itself) while this is the page's only pager that takes keys. With
 * two paged records side by side, or one inside the other, only the one a person works in moves.
 */
const isMine = (pager: HTMLElement, target: EventTarget | null) => {
  if (target instanceof Element && !isPage(target)) {
    const pane = paneOf(pager);
    return !!pane && recordOf(target) === pane;
  }
  return document.querySelectorAll(COUNTED).length === 1;
};

/** Whether a dialog or a menu stands open over the page, wherever the focus is. */
const overlayOpen = () =>
  [...document.querySelectorAll("dialog[open], [role='dialog'], [role='alertdialog'], [role='menu']")].some((overlay) =>
    overlay.checkVisibility(),
  );

/** Takes the step of a pager: the same link a press takes. Returns whether a person could reach one. */
const take = (step: HTMLElement): boolean => {
  // so `onNavigate` and the browser's own way stay one path; where the head scrolled away, the copy in its line is the
  // one within reach
  const way = step.dataset.step;
  const copies = [
    ...(step.closest("[data-slot='head']") ?? step.parentElement!).querySelectorAll<HTMLElement>(`[data-step="${way}"] .k2-btn`),
  ];
  const reachable = copies.find((copy) => !copy.closest("[inert]") && copy.checkVisibility({ visibilityProperty: true }));
  reachable?.click();
  return !!reachable;
};

/**
 * ← and → page the record of `nav`, or ↑ and ↓ where it stands beside its list: one press, one record. Returns the way
 * to stop.
 */
export const pageWithKeys = (nav: HTMLElement, prev: HTMLElement, next: HTMLElement, pager: () => RecordPager): (() => void) => {
  const stepOf = (event: KeyboardEvent, back: string, on: string) =>
    event.key === back ? (pager().prev ? prev : undefined) : event.key === on && pager().next ? next : undefined;
  const isPlain = (event: KeyboardEvent) =>
    // a key of an input method's composition belongs to the text being composed
    !isComposingKey(event) && !event.defaultPrevented && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey;

  const counted = (event: KeyboardEvent) => {
    if ("beside" in pager() || !isPlain(event) || event.repeat) return;
    const step = stepOf(event, "ArrowLeft", "ArrowRight");
    if (!step || !isMine(nav, event.target) || arrowOwner(event.target) || overlayOpen()) return;
    // without a step a person could reach, the key stays the page's
    if (take(step)) event.preventDefault();
  };

  // The text of a record scrolls with ↑ and ↓. A press in it leaves the focus on the page, so the press itself says
  // where the person reads.
  let readsText = false;
  const press = ({ target }: PointerEvent) => {
    readsText = target instanceof Element && !target.closest(".k2-pager") && !!paneOf(nav)?.contains(target);
  };
  const beside = (event: KeyboardEvent) => {
    const now = pager();
    if (!("beside" in now) || !isPlain(event) || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    const { target } = event;
    const list = document.getElementById(now.beside);
    const inList = target instanceof Element && !!list?.contains(target);
    const onPager = target instanceof Element && !!target.closest(".k2-pager") && paneOf(target) === paneOf(nav);
    if (!inList && !onPager && (!isPage(target) || readsText || document.querySelectorAll(BESIDE).length !== 1)) return;
    // the list around the focus gives its own walk away, but a part inside it keeps its keys
    const owner = arrowOwner(target) ?? (target instanceof Element ? target.closest("[aria-haspopup]") : null);
    if ((owner && !(inList && owner.contains(list))) || overlayOpen()) return;
    const step = event.repeat ? undefined : stepOf(event, "ArrowUp", "ArrowDown");
    // A press in the list never walks its rows as well: not on a held key, and not past the first or the last record.
    if ((step && take(step)) || inList) event.preventDefault();
  };

  document.addEventListener("keydown", counted);
  // before the list, whose own walk leaves out a press that is taken
  document.addEventListener("keydown", beside, true);
  document.addEventListener("pointerdown", press, true);
  return () => {
    document.removeEventListener("keydown", counted);
    document.removeEventListener("keydown", beside, true);
    document.removeEventListener("pointerdown", press, true);
  };
};
