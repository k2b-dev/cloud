import { isComposingKey } from "@k2b/stdlib/browser";
import { isVisible } from "../internal/visible";
import type { RecordPager } from "./record-pager";

// The keys of a record's pager (RecordPagerControls): loaded once a pager that takes keys stands in a browser, so a
// head without a pager, and the server, carry none of it.

/**
 * Whether an arrow key belongs to what has the focus rather than to the page: a field, a dialog, a menu, or a part that
 * moves with arrows itself (tabs, a choice, a slider, a grid, a tree, a grip). A pager never takes it there. v2's own
 * `Tabs` and `SegmentedControl` count by their part, also where they are links without a role: a person on a tab or a
 * value expects the arrows to move there, never to another record.
 */
const ownsArrows = (target: EventTarget | null) => {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])")) return true;
  return !!target.closest(
    "dialog, [role='dialog'], [role='alertdialog'], [role='menu'], [role='menubar'], [role='listbox'], [role='tablist'], [role='tab'], [role='radiogroup'], [role='slider'], [role='spinbutton'], [role='grid'], [role='treegrid'], [role='tree'], [role='toolbar'], [role='separator'], [role='combobox'], [data-k2-part='Tabs'], [data-k2-part='SegmentedControl']",
  );
};

const paneOf = (element: Element | null | undefined) => element?.closest("[data-k2-part='Pane']") ?? null;

/**
 * The record a key pressed on `target` belongs to: the nearest pane around it whose own head pages (a pager of a pane
 * inside it is that inner pane's).
 */
const recordOf = (target: Element) => {
  for (let pane = paneOf(target); pane; pane = paneOf(pane.parentElement))
    if ([...pane.querySelectorAll(".k2-pager[data-keys]")].some((pager) => paneOf(pager) === pane)) return pane;
  return null;
};

/**
 * Whether a key pressed with the focus on `target` is this pager's: the focus is in its record, the nearest paged pane
 * around the focus, or on no part at all (the page itself) while this is the page's only pager that takes keys. With
 * two paged records side by side, or one inside the other, only the one a person works in moves.
 */
const isMine = (pager: HTMLElement, target: EventTarget | null) => {
  if (target instanceof Element && target !== document.body && target !== document.documentElement) {
    const pane = paneOf(pager);
    return !!pane && recordOf(target) === pane;
  }
  return document.querySelectorAll(".k2-pager[data-keys]").length === 1;
};

/** Whether a dialog or a menu stands open over the page, wherever the focus is. */
const overlayOpen = () =>
  [...document.querySelectorAll("dialog[open], [role='dialog'], [role='alertdialog'], [role='menu']")].some((overlay) =>
    isVisible(overlay),
  );

/**
 * ← and → page the record of `nav`: one press, one record, the same link a press takes. Returns the way to stop.
 */
export const pageWithKeys = (nav: HTMLElement, prev: HTMLElement, next: HTMLElement, pager: () => RecordPager): (() => void) => {
  const keys = (event: KeyboardEvent) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    // a key of an input method's composition belongs to the text being composed
    if (isComposingKey(event)) return;
    if (event.repeat || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (!isMine(nav, event.target) || ownsArrows(event.target) || overlayOpen()) return;
    const step = event.key === "ArrowLeft" ? (pager().prev ? prev : undefined) : pager().next ? next : undefined;
    if (!step) return;
    // the same link a press takes, so `onNavigate` and the browser's own way stay one path; where the head scrolled
    // away, the copy in its line is the one within reach. Without a step a person could reach, the key stays the page's.
    const way = step.dataset.step;
    const copies = [
      ...(step.closest("[data-slot='head']") ?? step.parentElement!).querySelectorAll<HTMLElement>(`[data-step="${way}"] .k2-btn`),
    ];
    const reachable = copies.find((copy) => !copy.closest("[inert]") && isVisible(copy, { visibilityProperty: true }));
    if (!reachable) return;
    event.preventDefault();
    reachable.click();
  };
  document.addEventListener("keydown", keys);
  return () => document.removeEventListener("keydown", keys);
};
