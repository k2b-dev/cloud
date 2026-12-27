import { isComposingKey } from "@k2b/stdlib/browser";

/**
 * A window that stands in front of the page: a dialog, a menu, a panel or whatever else is open over it, known by what
 * it is to the browser and to assistive technology and not by who made it. A tooltip and a toast are none.
 */
const inFront = 'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"], [aria-modal="true"], [popover]:popover-open';

const windowOpen = () =>
  [...document.querySelectorAll(inFront)].some(
    (element) =>
      !element.closest('[data-k2-part="Toast"], [role="tooltip"]') &&
      !element.querySelector(':scope > [role="tooltip"]') &&
      element.checkVisibility({ visibilityProperty: true }),
  );

/** A text field, or a list to choose from, takes keys itself; a tick box or a button does not. */
const inText = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest("input:not([type=checkbox], [type=radio], [type=button]), textarea, select") !== null);

/**
 * Whether a pressed key is for what stands on the page, and so may act as a tool's shortcut there. In a text field it
 * belongs to the field, and while a window stands in front, to that window. Every shortcut on a tool's own content asks
 * this first. `hotkeys` of `@k2b/stdlib` does not: it takes a key with Ctrl or ⌘ from a field too.
 */
export const isPageKey = (event: KeyboardEvent) =>
  !event.defaultPrevented && !isComposingKey(event) && !inText(event.target) && !windowOpen();
