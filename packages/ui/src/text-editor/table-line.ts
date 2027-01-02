/**
 * The line above a table: the address of the chosen cell, and its content with an input of its own.
 *
 * The cell and the line show the same input, and only one of the two decides. `choices` in `table.ts` holds the one edit of
 * a table with its text, its place in the note and its undo step. The browser's caret stands either in the field of the
 * table or in the input here, and `inputs` says which one it is:
 *
 *  - A cell is only chosen: the field has the focus and is empty. The line shows what is stored.
 *  - Writing in the cell: the field holds the text and the caret, and the line copies it after every change.
 *  - A click from the cell into the line, and back: the edit goes on with the same text and the same undo step. The browser
 *    sets the caret where the click was. A cell that was only chosen is open from then on.
 *  - A letter right after that click: it goes into the element that has the focus, and that one decides already.
 *  - An input method or dictation in the middle of a word: its text belongs to the element where it began, and the other one
 *    copies it. A click into the other one takes the word as it stands into the note first; what the input method still
 *    sends to the old element no longer counts.
 *  - Pasting several lines or cells: the same as in the cell, so they go into the table from the chosen cell on.
 *  - The search opens and closes: the focus comes back to the note, so the cell is open again with the caret at the same
 *    letter.
 *  - Another person writes in the same cell: both texts are joined in the note. The element with the caret gets the result,
 *    with the caret at the same letter, and the other one copies it.
 *  - Another person deletes the cell: the text comes back to the person who wrote it. The line has no cell any more, so the
 *    field of the table takes the focus and the letters that still come.
 */
import type { EditorView } from "@codemirror/view";
import type { TableTools } from "./table";

/** A as the first column, then up to Z and on with AA, as formulas name them. */
const letters = (column: number): string =>
  (column < 26 ? "" : letters(Math.floor(column / 26) - 1)) + String.fromCharCode(65 + (column % 26));
const addressOf = ({ r0, r1, c0, c1 }: ReturnType<TableTools["areaOf"]>) => {
  const first = `${letters(c0)}${r0 + 1}`,
    last = `${letters(c1)}${r1 + 1}`;
  return first === last ? first : `${first}:${last}`;
};

/** What the line of a grid covers at the top when a key goes to another cell; a little air belongs to it. */
const rooms = new WeakMap<HTMLElement, () => number>();
export const lineRoom = (wrap: HTMLElement): number => rooms.get(wrap)?.() ?? 0;

/** Brings the line above this grid to life, once. */
export const attachLine = (view: EditorView, tools: TableTools, wrap: HTMLElement): void => {
  const element = wrap.parentElement?.querySelector<HTMLElement>(":scope > .k2b-ste-line");
  if (!element || rooms.has(wrap)) return;
  const { areaOf, bringIntoView, cellAt, cellDisplayMap, cellOf, choices, chosenWrap, commit, fieldOf, inputs, leaveField } = tools;
  const { listenInput, open, placeSelection, pressKey, scrollMargins, show, tableHost, tableOf } = tools;
  const field = fieldOf(wrap);
  const document = wrap.ownerDocument;
  const label = (action: "writeFormula" | "cellContent") => view.state.facet(tableHost)?.actionLabel?.(action) ?? "";

  const address = document.createElement("span");
  address.className = "k2b-ste-line-address";
  const formula = document.createElement("button");
  formula.type = "button";
  formula.tabIndex = -1;
  formula.className = "k2b-ste-line-formula";
  formula.innerHTML = '<i class="ti ti-math-function" aria-hidden="true"></i>';
  // The focus stays where the person writes.
  element.addEventListener("mousedown", (event) => input.contains(event.target as Node) || event.preventDefault());
  const input = document.createElement("div");
  input.className = "k2b-ste-line-input";
  input.setAttribute("role", "textbox");
  input.spellcheck = true;
  const bar = document.createElement("div");
  bar.className = "k2b-ste-line-bar";
  bar.append(address, formula, input);

  const chosen = () => (chosenWrap(view) === wrap && field.dataset.state ? choices.get(view) : undefined);

  /** Ends with the choice. */
  let active: AbortController | undefined;
  /** The place at the top of the page, below the bars that stay there already. */
  const keepBelowBars = () => {
    const tops = view.state.facet(scrollMargins).map((margin) => margin(view)?.top ?? 0);
    element.style.setProperty("--k2b-ste-line-top", `${Math.max(0, ...tops)}px`);
  };
  const begin = () => {
    element.firstElementChild!.after(bar);
    active = new AbortController();
    const { signal } = active;
    formula.ariaLabel = formula.title = label("writeFormula");
    keepBelowBars();
    const scrolled = () => {
      if (!wrap.isConnected) return active?.abort();
      element.removeAttribute("data-waits");
      keepBelowBars();
    };
    document.addEventListener("scroll", scrolled, { capture: true, passive: true, signal });
    // The keyboard of a phone covers the lower part of the page. Who writes in the line has to see it.
    const viewport = document.defaultView!.visualViewport;
    const covered = () => {
      if (document.activeElement !== input || !viewport) return;
      const hidden = Math.max(0, document.defaultView!.innerHeight - viewport.height - viewport.offsetTop);
      element.style.scrollMargin = `8px 0 ${hidden + 8}px`;
      element.scrollIntoView({ block: "nearest" });
      element.style.scrollMargin = "";
    };
    viewport?.addEventListener("resize", covered, { signal });
  };

  /** A press chose the cell, so the page stays where it is, and a line at the top that would cover the cell waits. */
  let pressed = false;
  const byKey = () => {
    pressed = false;
    if (!element.hasAttribute("data-waits")) return;
    element.removeAttribute("data-waits");
    const choice = chosen();
    if (choice) bringIntoView(view, wrap, choice.b);
  };
  rooms.set(wrap, () => (pressed ? 0 : element.offsetHeight + 6));
  const mayWait = () => {
    element.removeAttribute("data-waits");
    const choice = pressed && chosen();
    const cell = choice && cellAt(wrap, choice.b.r, choice.b.c);
    if (cell && cell.getBoundingClientRect().top < element.getBoundingClientRect().bottom) element.setAttribute("data-waits", "");
  };

  let shown = "";
  const draw = () => {
    const choice = chosen();
    element.toggleAttribute("data-active", !!choice);
    if (!choice) {
      active?.abort();
      active = undefined;
      shown = address.textContent = input.textContent = "";
      // The line is as the server drew it again.
      bar.remove();
      element.removeAttribute("style");
      return;
    }
    if (!active) begin();
    const area = areaOf(choice);
    const text = choice.edit || choice.composing ? field.textContent : cellDisplayMap(cellOf(tableOf(view), choice.a)?.text ?? "").text;
    // The input with the caret has its text already.
    if (inputs.get(field) !== input && input.textContent !== text) input.textContent = text;
    const at = addressOf(area);
    if (at === shown) return;
    shown = at;
    address.textContent = at;
    formula.disabled = choice.a.r === 0;
    input.setAttribute("aria-label", `${label("cellContent")} ${at}`);
    input.scrollLeft = 0;
    mayWait();
  };
  const follow = () => {
    const on = field.contentEditable !== "false";
    // A text that just became read-only keeps the focus in the field until the person may write again.
    if (!on && inputs.delete(field)) field.focus({ preventScroll: true });
    if (input.contentEditable !== field.contentEditable) input.contentEditable = field.contentEditable;
    draw();
  };
  // Whatever chooses, writes or draws the table anew ends in its field, so the line follows that alone.
  new MutationObserver(follow).observe(field, {
    attributeFilter: ["data-state", "contenteditable"],
    characterData: true,
    childList: true,
    subtree: true,
  });

  /** The word of an input method goes into the note before the other element takes over. */
  const settle = () => {
    const choice = choices.get(view);
    if (choice?.composing !== true) return;
    choice.composing = false;
    if (choice.edit || field.textContent) commit(view);
  };
  field.addEventListener("blur", ({ relatedTarget }) => {
    if (relatedTarget !== input) return;
    settle();
    inputs.set(field, input);
  });
  input.addEventListener("blur", ({ relatedTarget }) => {
    if (relatedTarget !== field) return;
    settle();
    inputs.delete(field);
  });
  /** The cell opens, or stays open, with the caret here. A press sets its own caret right after this. */
  const enter = () => {
    const choice = chosen();
    if (!choice || view.state.readOnly) return;
    inputs.set(field, input);
    choice.held = true;
    if (!choice.edit) return open(view, wrap);
    // From here on the arrow keys move in the text.
    choice.edit.over = false;
    show(view, wrap);
    placeSelection(field, ...choice.edit.caret);
  };
  input.addEventListener("focus", enter);
  input.addEventListener("focusout", (event) => leaveField(view, wrap, event));
  input.addEventListener("keydown", (event) => pressKey(view, wrap, event));
  listenInput(view, wrap, input);

  for (const part of [wrap, element]) {
    part.addEventListener("pointerdown", () => (pressed = true), true);
    for (const name of ["keydown", "beforeinput"]) part.addEventListener(name, byKey, true);
  }
  formula.addEventListener("click", () => {
    input.focus({ preventScroll: true });
    const text = field.textContent!;
    if (text.startsWith("=")) return placeSelection(field, text.length);
    field.textContent = "=";
    placeSelection(field, 1);
    commit(view);
  });
  follow();
};
