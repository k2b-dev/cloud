/**
 * What a page swap carries from the field that started it (Enter in a search) to the same field of the next page.
 * Only such a swap needs it, so `swapPage()` loads this module when it starts from a field; no island's first
 * JavaScript holds it.
 */
import { carriable, type Focus, type Selection } from "./typed-fields";

/**
 * What makes two fields the same across pages: tag (an input), type, `name`, `aria-label` (missing and empty alike)
 * and the text its `aria-labelledby` names. Never their place.
 */
type Identity = { type: string; name: string; label: string; labelledBy: string };
/** The trimmed text of the elements `aria-labelledby` names, joined; undefined when one of them is not there. */
const labelledBy = (field: HTMLInputElement): string | undefined => {
  const parts: string[] = [];
  for (const id of field.getAttribute("aria-labelledby")?.trim().split(/\s+/).filter(Boolean) ?? []) {
    const label = field.ownerDocument.getElementById(id);
    if (!label) return undefined;
    parts.push(label.textContent?.trim() ?? "");
  }
  return parts.join(" ");
};
/** The field's identity; undefined when its label names an element that is not there, so it is never carried. */
const identity = (field: HTMLInputElement): Identity | undefined => {
  const referenced = labelledBy(field);
  return referenced === undefined
    ? undefined
    : { type: field.type, name: field.name, label: field.getAttribute("aria-label") ?? "", labelledBy: referenced };
};
/** The fields of `root` with this identity; only the single one can stand for the field of the other page. */
const namesakes = (root: Element, wanted: Identity): HTMLInputElement[] =>
  [...root.querySelectorAll("input")].filter((field) => {
    const found = identity(field);
    return (
      found !== undefined &&
      found.type === wanted.type &&
      found.name === wanted.name &&
      found.label === wanted.label &&
      found.labelledBy === wanted.labelledBy
    );
  });

/** The text and selection a page swap carries from the field that started it to its namesake on the next page. */
export type SwapCarry = {
  identity: Identity;
  value: string;
  /** The person typed since the swap started: the text at the commit differs from the text at the start. */
  typed: boolean;
  selection: Selection;
};

/**
 * At the commit: the field's text and selection, when it may still be carried (its `autocomplete` may have changed
 * since the start) and it is the only field of its identity in `root`.
 */
export const captureSwapField = (root: Element, field: HTMLInputElement, start: string): SwapCarry | undefined => {
  const found = carriable(field) ? identity(field) : undefined;
  if (!found || namesakes(root, found).length !== 1) return undefined;
  return {
    identity: found,
    value: field.value,
    typed: field.value !== start,
    selection: [field.selectionStart, field.selectionEnd, field.selectionDirection],
  };
};

/**
 * After the new page mounted: its only editable field of the same identity takes the text and the selection. A
 * page without exactly one such field takes nothing; a field at the same place but of another name never does.
 * `restored` is set when the field took words the page has not seen yet: the caller focuses the field, then lets the
 * island hear them (`announceSwapField`).
 */
export const restoreSwapField = (root: Element, carry: SwapCarry): Focus | undefined => {
  const found = namesakes(root, carry.identity);
  const field = found.length === 1 ? found[0] : undefined;
  if (!field || !carriable(field) || field.disabled || field.readOnly) return undefined;
  if (field.value === carry.value) return { field, selection: carry.selection };
  field.value = carry.value;
  // The page's own words written differently (a trimmed query, say) are no new intent: no event, so no new search.
  return { field, selection: carry.selection, ...(carry.typed ? { restored: carry.value } : {}) };
};

/**
 * Words typed while the page loaded, after their field has the focus: like a browser's own replacement of the text, so
 * the island hears them as typing, and a swap it starts from them finds its field focused.
 */
export const announceSwapField = ({ field, restored }: Focus): void => {
  if (restored !== undefined) field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText" }));
};
