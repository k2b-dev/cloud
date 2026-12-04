/**
 * Text a person typed into an island's server markup before the island rendered over it.
 *
 * Islands re-render instead of hydrating, so the browser element the person typed into is replaced. The page records
 * every field that received a trusted `input` event (TYPED_INPUT_SCRIPT, inline before the island loader), and the
 * mount runtime carries only those fields' text to the same field of the new markup. Values the browser restored by
 * itself (form restoration, autofill without an input event) are not the person's typing and stay out.
 */

/** Key of the page's set of fields that received the person's input. */
const TYPED = "__k2bSsrTyped";
/** Key of the field with an input method composition in progress, if any. */
const COMPOSING = "__k2bSsrComposing";

/**
 * Inline classic script that `html()` writes at the start of `<body>`, before any island markup: capture listeners
 * that remember each field the person typed into, and the field with an input method composition in progress.
 */
export const TYPED_INPUT_SCRIPT = `addEventListener("input",e=>{e.isTrusted&&(globalThis.${TYPED}??=new WeakSet).add(e.target)},!0);addEventListener("compositionstart",e=>{globalThis.${COMPOSING}=e.target},!0);addEventListener("compositionend",()=>{globalThis.${COMPOSING}=null},!0)`;

/**
 * Whether a composition (an input method building a character, say for Japanese) runs inside `root`. Rendering over it
 * would cancel the person's unfinished character, so the island waits for `compositionend`.
 */
/** The field with an input method composition in progress, if any. */
export const composingField = (): Element | undefined => {
  const target = (globalThis as { [COMPOSING]?: unknown })[COMPOSING];
  return target instanceof Element ? target : undefined;
};

export const composingIn = (root: Element): boolean => {
  const target = (globalThis as { [COMPOSING]?: unknown })[COMPOSING];
  return target instanceof Node && root.contains(target);
};

type TextField = HTMLInputElement | HTMLTextAreaElement;
type Selection = [start: number | null, end: number | null, direction: TextField["selectionDirection"]];
/** One field's typed text, found by its identity and its place among fields of the same identity. */
type Carried = { key: string; index: number; count: number; value: string; server: string; selection?: Selection };

const TEXT_TYPES = ["text", "search", "email", "url", "tel"];

/** Text fields by identity: tag, type, `name` and `aria-label`, in document order. Password and file fields never take part. */
const textFields = (root: Element): Map<string, TextField[]> => {
  const fields = new Map<string, TextField[]>();
  for (const field of root.querySelectorAll<TextField>("textarea,input")) {
    if (field.localName !== "textarea" && !TEXT_TYPES.includes(field.type)) continue;
    const key = [field.localName, field.type, field.name, field.getAttribute("aria-label") ?? ""].join("\u0000");
    const list = fields.get(key);
    if (list) list.push(field);
    else fields.set(key, [field]);
  }
  return fields;
};

/** Whether `node` is a text field the person typed into and whose text differs from the server's. */
export const typedField = (node: Element): boolean => {
  const typed = (globalThis as { [TYPED]?: WeakSet<EventTarget> })[TYPED];
  return (
    typed?.has(node) === true &&
    (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) &&
    node.value !== node.defaultValue
  );
};

/** Before the island renders: the text typed into its server fields, and the selection of the focused one. */
export const captureTypedFields = (root: Element): Carried[] => {
  const typed = (globalThis as { [TYPED]?: WeakSet<EventTarget> })[TYPED];
  if (!typed) return [];
  const carried: Carried[] = [];
  for (const [key, list] of textFields(root))
    list.forEach((field, index) => {
      if (!typed.has(field) || field.value === field.defaultValue) return;
      carried.push({
        key,
        index,
        count: list.length,
        value: field.value,
        server: field.defaultValue,
        ...(field === document.activeElement
          ? { selection: [field.selectionStart, field.selectionEnd, field.selectionDirection] satisfies Selection }
          : {}),
      });
    });
  return carried;
};

/**
 * The field's effective `autocomplete`: its own attribute, or without one that of its form, as browsers inherit it.
 * `off` asks the browser to keep no copy of the words, and a swap keeps none either.
 */
const optedOut = (field: HTMLInputElement): boolean => {
  const own = field.getAttribute("autocomplete")?.trim().toLowerCase();
  return (own || field.form?.getAttribute("autocomplete")?.trim().toLowerCase()) === "off";
};
/** A single-line text field a page swap may carry: named, no password (by type) and not `autocomplete="off"`. */
const carriable = (field: Element): field is HTMLInputElement =>
  field instanceof HTMLInputElement && TEXT_TYPES.includes(field.type) && field.name !== "" && !optedOut(field);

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

/** The focused field of `root` when a page swap starts (Enter in a search), if a swap may carry it. */
export const swapField = (root: Element): HTMLInputElement | undefined => {
  const field = document.activeElement;
  return field && carriable(field) && root.contains(field) ? field : undefined;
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

type Focus = { field: TextField; selection: Selection; restored?: string };

/** The text a field gets: the typed value, or for a textarea with text the island put there itself, that text first. */
const merge = (field: TextField, island: string, server: string, value: string): string => {
  if (field.localName !== "textarea" || island === server || island === "") return value;
  // A restored draft stays. What the person added to the server's text follows it on a new line.
  const added = (value.startsWith(server) ? value.slice(server.length) : value).trimStart();
  return added ? `${island}\n${added}` : island;
};

/**
 * After the island rendered: each carried text goes to its counterpart, the field with the same identity at the same
 * place, when the new markup has as many fields of that identity and the counterpart is editable. Otherwise the text is
 * dropped, never given to another field. Returns the counterpart of the field that had focus, where its selection goes,
 * and the text it got, for the caller to focus.
 */
export const restoreTypedFields = (root: Element, carried: readonly Carried[]): Focus | undefined => {
  if (!carried.length) return undefined;
  const fields = textFields(root);
  let focus: Focus | undefined;
  for (const { key, index, count, value, server, selection } of carried) {
    const list = fields.get(key);
    const field = list?.length === count ? list[index] : undefined;
    if (!field || field.disabled || field.readOnly) continue;
    const island = field.value;
    const next = merge(field, island, server, value);
    const changed = next !== island;
    if (changed) {
      field.value = next;
      // Like a browser's own replacement of the text, so handlers that read `inputType` work.
      field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertReplacementText" }));
      // A field without focus is done, as if the person had left it.
      if (!selection) field.dispatchEvent(new Event("change", { bubbles: true }));
    }
    if (selection) {
      // The selection keeps its distance to the end of the typed text, which stays at the end of the field.
      const [start, end, direction] = selection;
      const place = (at: number | null) => (at === null ? null : Math.max(0, next.length - (value.length - at)));
      focus = { field, selection: [place(start), place(end), direction], ...(changed ? { restored: next } : {}) };
    }
  }
  return focus;
};

/**
 * Focus the counterpart of the focused field with the person's selection. Its value was set before the focus, so the
 * browser would not report a change on leaving it: if the person leaves it unchanged, `change` follows then.
 */
export const focusTypedField = ({ field, selection: [start, end, direction], restored }: Focus) => {
  field.focus();
  if (start !== null && end !== null) field.setSelectionRange(start, end, direction ?? undefined);
  if (restored !== undefined)
    field.addEventListener(
      "blur",
      () => {
        if (field.value === restored) field.dispatchEvent(new Event("change", { bubbles: true }));
      },
      { once: true },
    );
};
