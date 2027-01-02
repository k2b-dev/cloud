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

/** Changes the text in its node. With a new node the browser would check the styles around it once more, at every key. */
const write = (element: HTMLElement, text: string) => {
  const { firstChild: node } = element;
  if (node instanceof Text && !node.nextSibling && text) node.data = text;
  else element.textContent = text;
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
  /** How far the bars reach that stay at the top of the page already. The line stays below them. */
  let top = 0;
  const stayBelow = () => element.style.setProperty("--k2b-ste-line-top", `${top}px`);
  /** A press chose the cell, so the page stays where it is, and a line at the top that would cover the cell waits. */
  let pressed = false;
  /** Nobody looked yet whether the line covers the pressed cell. */
  let asks = false;
  /** Another cell stands in the line, which shows its beginning. */
  let another = false;
  /**
   * Asks where the line stands together with everything else that the editor measures before the next picture. Asked right
   * after a press, the browser would lay out the whole text once more for it.
   */
  const place = () =>
    view.requestMeasure({
      key: element,
      read: () => {
        const choice = chosen();
        if (!choice) return null;
        const line = element.getBoundingClientRect();
        const cell = asks && cellAt(wrap, choice.b.r, choice.b.c);
        return {
          covers: !!cell && cell.getBoundingClientRect().top < line.bottom,
          away: line.top - element.parentElement!.getBoundingClientRect().top,
          behind: another && input.scrollLeft > 0,
          end: Math.max(0, ...view.state.facet(scrollMargins).map((margin) => margin(view)?.top ?? 0)),
        };
      },
      write: (at) => {
        if (!at) return;
        if (at.end !== top) {
          top = at.end;
          stayBelow();
          return place();
        }
        asks = another = false;
        if (at.behind) input.scrollLeft = 0;
        if (at.covers) element.setAttribute("data-waits", "");
        // Once the line has left its own place, rows pass above it, and it covers them.
        const away = at.away > 0.5 && !at.covers;
        element.toggleAttribute("data-away", away);
        if (away) element.style.setProperty("--k2b-ste-line-cover", `${Math.min(top, Math.ceil(at.away))}px`);
      },
    });
  const begin = () => {
    active = new AbortController();
    const { signal } = active;
    element.firstElementChild!.after(bar);
    stayBelow();
    formula.ariaLabel = formula.title = label("writeFormula");
    const scrolled = () => {
      if (!wrap.isConnected) return active?.abort();
      element.removeAttribute("data-waits");
      asks = false;
      place();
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

  const byKey = () => {
    pressed = false;
    if (!asks && !element.hasAttribute("data-waits")) return;
    asks = false;
    element.removeAttribute("data-waits");
    const choice = chosen();
    if (choice) bringIntoView(view, wrap, choice.b);
    place();
  };
  rooms.set(wrap, () => (pressed ? 0 : element.offsetHeight + 6));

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
      for (const name of ["style", "data-away"]) element.removeAttribute(name);
      return;
    }
    if (!active) begin();
    const area = areaOf(choice);
    const text = choice.edit || choice.composing ? field.textContent : cellDisplayMap(cellOf(tableOf(view), choice.a)?.text ?? "").text;
    // The input with the caret has its text already.
    if (inputs.get(field) !== input && input.textContent !== text) write(input, text);
    const at = addressOf(area);
    if (at === shown) return;
    shown = at;
    write(address, at);
    formula.disabled = choice.a.r === 0;
    input.setAttribute("aria-label", `${label("cellContent")} ${at}`);
    element.removeAttribute("data-waits");
    another = true;
    asks = pressed;
    place();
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
