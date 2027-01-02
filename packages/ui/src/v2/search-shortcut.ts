import { onCleanup } from "solid-js";
import { MODAL, POPOVER_OPEN } from "../internal/top-layer";

/** The place of a head's search: the end of a pane's or a workspace's head bar. */
export const headEnd = '[data-slot="head"] > .k2-bar > .k2-bar-end';

/** Typing goes on here: a field, a text that can be edited, or a widget that takes keys itself. */
const typingIn = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || target.closest("input, textarea, select, [role='textbox'], [role='combobox']") !== null);

/**
 * "/" opens the search of a head, as in most apps (after Z2's #4290): where the person is not typing, and not in a
 * dialog, a menu or a list (nor while a modal dialog, an open menu or another popup is open, whose own keys may take
 * "/"), the first head or filter search in sight takes the focus. "/" with Shift counts (German: Shift+7), and so does "/" with
 * AltGr (Ctrl+Alt on Windows); a key that composes (an IME) and a handler that took the key first win. One listener
 * serves every search in these two places.
 */
const openSearch = (event: KeyboardEvent) => {
  if (event.key !== "/" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (event.getModifierState("AltGraph") ? event.metaKey : event.ctrlKey || event.metaKey || event.altKey) return;
  if (typingIn(event.target)) return;
  if (
    event.target instanceof Element &&
    event.target.closest("dialog, [role='dialog'], [role='alertdialog'], [role='menu'], [role='listbox']")
  )
    return;
  if (document.activeElement?.matches('[aria-expanded="true"]')) return;
  // the toasts' region stays an open popup while it shows one, and takes no keys
  if (document.querySelector(`dialog[open]${MODAL}, [aria-modal='true'], [popover]${POPOVER_OPEN}:not([data-k2-part='Toast'])`)) return;
  const field = [
    ...document.querySelectorAll<HTMLInputElement>(
      `${headEnd} > .k2-input[data-head-search] > input[type="search"], .k2-fbar-search > .k2-input > input[type="search"]`,
    ),
  ].find((input) => !input.disabled && !input.closest("[inert]") && input.getClientRects().length > 0);
  if (!field) return;
  event.preventDefault();
  // The search of a list comes into view over the rows (filter-hold.ts), so they stay where they are. Only a search
  // further down than the view, under tall tiles, is scrolled to.
  field.focus({ preventScroll: true });
  field.scrollIntoView({ block: "nearest", inline: "nearest" });
};
let slashSearches = 0;

export const listenForSearch = () => {
  if (slashSearches++ === 0) document.addEventListener("keydown", openSearch);
  onCleanup(() => {
    if (--slashSearches === 0) document.removeEventListener("keydown", openSearch);
  });
};
