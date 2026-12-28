import { isComposingKey } from "@k2b/stdlib/browser";
import { Dialog } from "@k2b/ui/v2";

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

let asking = 0;

/**
 * From the call until `ask` has answered or failed, no key is the page's. For a question, which is drawn a moment after
 * the press that asks it, the first one of a visit most of all: `windowOpen` cannot see it before that.
 */
export const whileAsking = async <T>(ask: () => Promise<T>) => {
  asking++;
  try {
    return await ask();
  } finally {
    asking--;
  }
};

/** `Dialog.confirm` for a tool with shortcuts, which never calls that by itself. */
export const askFirst = (question: Parameters<typeof Dialog.confirm>[0]) => whileAsking(() => Dialog.confirm(question));

/**
 * Whether a pressed key is for what stands on the page, and so may act as a tool's shortcut there. In a text field it
 * belongs to the field, and while a question is asked or a window stands in front, to that. Every shortcut on a tool's own content asks
 * this first. `hotkeys` of `@k2b/stdlib` does not: it takes a key with Ctrl or ⌘ from a field too.
 */
export const isPageKey = (event: KeyboardEvent) =>
  asking === 0 && !event.defaultPrevented && !isComposingKey(event) && !inText(event.target) && !windowOpen();
