/**
 * An open formula in a table: the colors of its addresses, the frames around their cells, the letters and numbers at the
 * edges, and the addresses that a person adds by pointing at cells. What a formula means, and where an address can stand,
 * says the host alone (`formulas.read` and `formulas.point`).
 *
 * `choices` in `table.ts` holds the one edit of a table, and `inputs` says whether the cell or the line above has the
 * caret. Pointing writes into that edit at that caret, as a key does, and never takes the focus. What a click does:
 *
 *  - Where an address can stand, behind `=`, `(`, a separator, an operator, or `D2:`: the address of the cell comes in at
 *    the caret, in place of a selection, and the caret stands behind it. The formula stays open.
 *  - Right after a letter, a finished number, an address or a `)`, inside of a word or a text: no address fits. The formula
 *    closes, and the cell is chosen, as with any other text. The text stays as it was typed.
 *  - A second click: the new address replaces the one just added. With Shift it becomes a range from there.
 *  - After a key, or after the person moved the caret, also back to the same place: the address is no longer the one just
 *    added, so the first two rules hold.
 *  - Dragging makes a range, and back over the first cell it is that one cell again.
 *  - The head of a column, its title or its letter: the whole column. Dragging goes on over whole columns.
 *  - The cell of the formula itself and the line above: they only move the caret.
 *  - Another table, or the text beside the table: the formula closes, and the person goes there.
 *  - A link or a tag in a cell: the cell, as anywhere else in it. Where no address fits, the click opens it, as always.
 *  - In the middle of a word of an input method: the word goes into the note as it stands. Then the same rules hold.
 *  - A tap on a phone is a click. Dragging a finger scrolls.
 *  - Another person changes the formula meanwhile, for example with a new row: an address just added is still the one that
 *    the caret stands behind. If its cell is gone, the formula shows `#REF!`, and nothing is replaced any more.
 *
 * Every added address is one undo step, however often the next click replaced it, and so is what was typed between two.
 */
import type { EditorView } from "@codemirror/view";
import type { FormulaArea } from "./markdown-table";
import type { Edit, Spot, TableTools } from "./table";

const COLORS = 6;
const highlight = (color: number) => `k2b-ste-reference-${color}`;

/** The address that the next click replaces. */
type Pointed = {
  edit: Edit;
  text: string;
  from: number;
  to: number;
  /** Only the end of a range, behind its colon. */
  part: boolean;
  /** Which of how many references it is, to find it again after a change of somebody else. */
  index: number;
  count: number;
  start: Spot;
  end: Spot;
  columns: boolean;
};
const pointed = new WeakMap<EditorView, Pointed>();

type Target = Pick<Pointed, "start" | "end" | "columns">;

const isSame = (a: Spot, b: Spot) => a.r === b.r && a.c === b.c;
const spotOf = (cell: HTMLElement): Spot => ({ r: Number(cell.dataset.r), c: Number(cell.dataset.c) });
const cellOf = (target: EventTarget | null) =>
  target instanceof Element ? target.closest("th, td")?.querySelector<HTMLElement>(".k2b-ste-cell") : null;

/** The formula that a person writes in this grid, in the cell or in the line above. The header holds only titles. */
const openFormula = (view: EditorView, tools: TableTools, wrap: HTMLElement) => {
  const choice = tools.choices.get(view);
  const { read, point } = view.state.facet(tools.tableHost)?.formulas ?? {};
  if (!read || !point || !choice?.held || !choice.a.r || view.state.readOnly || tools.chosenWrap(view) !== wrap) return null;
  const field = tools.fieldOf(wrap);
  if (!(choice.edit || choice.composing) || !field.textContent!.startsWith("=")) return null;
  if (choice.composing === true) {
    choice.composing = false;
    tools.commit(view);
  }
  const table = tools.tableOf(view);
  const { edit } = choice;
  return edit && table
    ? { formulas: { read, point }, field, table, edit, row: choice.a.r, own: choice.a, text: tools.textOf(field) }
    : null;
};
type OpenFormula = NonNullable<ReturnType<typeof openFormula>>;

/** The address just added, as long as the caret still stands behind it. */
const lastPointed = (view: EditorView, tools: TableTools, { formulas, field, table, edit, row, text }: OpenFormula): Pointed | null => {
  const last = pointed.get(view);
  if (last?.edit !== edit) return null;
  const [anchor, head] = tools.selectionOffsets(field);
  if (anchor !== head) return null;
  if (text === last.text) return anchor === last.to ? last : null;
  // Every key of this person forgets the address, so somebody else changed the formula.
  const references = formulas.read(text, table, row);
  const reference = references[last.index];
  if (references.length !== last.count || reference?.to !== anchor) return null;
  const { r0, r1, c0, c1 } = reference.area;
  const from = last.part ? text.lastIndexOf(":", reference.to) + 1 : reference.from;
  return { ...last, text, from, to: anchor, start: { r: r0, c: c0 }, end: { r: r1, c: c1 } };
};

/** Writes the address of these cells. False where none can stand. */
const point = (view: EditorView, tools: TableTools, wrap: HTMLElement, formula: OpenFormula, target: Target): boolean => {
  const { formulas, field, table, edit, row, text } = formula;
  const last = lastPointed(view, tools, formula);
  const selection = tools.selectionOffsets(field);
  const { from, to } = last ?? { from: Math.min(...selection), to: Math.max(...selection) };
  const address = formulas.point(text, { from, to }, table, { ...target, row });
  if (address === null) return false;
  const next = text.slice(0, from) + address + text.slice(to);
  const end = from + address.length;
  if (next !== text) {
    // Another cell for the same address goes on in its undo step.
    edit.apart = !last;
    field.textContent = next;
    tools.placeSelection(field, end);
    tools.commit(view);
  }
  edit.apart = true;
  // The note took the change, or the person was told why not.
  if (field.textContent !== next || tools.choices.get(view)?.edit !== edit) return true;
  const references = formulas.read(next, table, row);
  const index = references.findIndex((reference) => reference.to === end);
  pointed.set(view, {
    ...target,
    edit,
    text: next,
    from,
    to: end,
    part: /:\s*$/.test(next.slice(0, from)),
    index,
    count: references.length,
  });
  const titles = new Set([target.start, target.end].map(({ c }) => tools.titleOf(table, c)).filter(Boolean));
  field.nextElementSibling!.textContent = [address, ...titles].join(", ");
  // Nothing was typed, so no suggestion has to cover the cells.
  wrap.dispatchEvent(new CustomEvent("k2b-ste-formula-point", { bubbles: true }));
  return true;
};

/** A pointer that hardly moved still clicks, as on a cell. */
const DRAGS = 5;
/** A press on a cell while a formula is open. False when the press means something else. */
const pressFormula = (view: EditorView, tools: TableTools, wrap: HTMLElement, event: MouseEvent): boolean => {
  const target = event.target as Element;
  const letter = target.closest(".k2b-ste-columnMenu");
  if (event.button || (target.closest("button") && !letter)) return false;
  const cell = cellOf(target);
  const formula = cell && openFormula(view, tools, wrap);
  if (!formula) return false;
  const at = spotOf(cell);
  const last = event.shiftKey ? lastPointed(view, tools, formula) : null;
  const columns = last?.columns ?? (!!letter || at.r === 0);
  if (!point(view, tools, wrap, formula, { start: last?.start ?? at, end: at, columns })) return false;
  event.preventDefault();
  const page = wrap.ownerDocument.defaultView!;
  const drag = (move: MouseEvent) => {
    const now = openFormula(view, tools, wrap);
    // The first move after the release ends it.
    if (!move.buttons || now?.edit !== formula.edit) return page.removeEventListener("mousemove", drag);
    if (Math.hypot(move.clientX - event.clientX, move.clientY - event.clientY) < DRAGS) return;
    const over = cellOf(wrap.ownerDocument.elementFromPoint(move.clientX, move.clientY));
    const before = lastPointed(view, tools, now);
    if (!over || !wrap.contains(over) || !before) return;
    const end = spotOf(over);
    if (isSame(end, before.end) || !point(view, tools, wrap, now, { ...before, end })) return;
    tools.bringIntoView(view, wrap, end);
  };
  page.addEventListener("mousemove", drag);
  // The release would follow a link in the cell, or open the menu of the column.
  const swallow = (click: Event) => {
    click.preventDefault();
    click.stopPropagation();
  };
  const done = new AbortController();
  const { signal } = done;
  page.addEventListener("click", swallow, { capture: true, signal });
  page.addEventListener("mouseup", () => setTimeout(() => done.abort()), { capture: true, signal });
  page.addEventListener("pointerdown", () => done.abort(), { capture: true, signal });
  return true;
};

/** Alt and an arrow key choose the next cell, from the address just added or from the formula on; with Shift, a range. */
export const pointByKey = (view: EditorView, tools: TableTools, wrap: HTMLElement, { key, shiftKey }: KeyboardEvent): void => {
  const formula = openFormula(view, tools, wrap);
  if (!formula) return;
  const down = Number(key === "ArrowDown") - Number(key === "ArrowUp"),
    right = Number(key === "ArrowRight") - Number(key === "ArrowLeft");
  const last = lastPointed(view, tools, formula);
  const range = shiftKey ? last : null;
  const next = ({ r, c }: Spot): Spot => ({ r: r + down, c: c + right });
  let end = next(last?.end ?? formula.own);
  // A formula cannot use its own cell.
  if (!range && isSame(end, formula.own)) end = next(end);
  if (!tools.cellAt(wrap, end.r, end.c)) return;
  if (point(view, tools, wrap, formula, { start: range?.start ?? end, end, columns: range?.columns ?? end.r === 0 }))
    tools.bringIntoView(view, wrap, end);
};

/** The part of an element's text from one place to another. */
const rangeIn = (element: HTMLElement, from: number, to: number): Range | null => {
  const range = element.ownerDocument.createRange();
  const texts = element.ownerDocument.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let before = 0;
  let begun = false;
  for (let node = texts.nextNode(); node; node = texts.nextNode()) {
    const { length } = node as Text;
    if (!begun && from < before + length) {
      range.setStart(node, from - before);
      begun = true;
    }
    if (begun && to <= before + length) {
      range.setEnd(node, to - before);
      return range;
    }
    before += length;
  }
  return null;
};

/** The names of the browser's highlights count for the whole page, and only one grid has the focus. */
let painted: HTMLElement | undefined;
const paint = (wrap: HTMLElement, elements: HTMLElement[], references: { from: number; to: number; color: number }[]) => {
  // A browser without them shows the frames alone.
  const registry = globalThis.CSS?.highlights;
  if (!registry || (!references.length && painted !== wrap)) return;
  painted = references.length ? wrap : undefined;
  for (let color = 1; color <= COLORS; color++) {
    const ranges = elements.flatMap((element) =>
      references.flatMap(({ from, to, color: own }) => (own === color ? (rangeIn(element, from, to) ?? []) : [])),
    );
    if (ranges.length) registry.set(highlight(color), new Highlight(...ranges));
    else registry.delete(highlight(color));
  }
};

const attached = new WeakSet<HTMLElement>();
/** Shows the formula of the chosen cell in this grid, once it has one. Comes after the line above, whose text it colors. */
export const attachFormula = (view: EditorView, tools: TableTools, wrap: HTMLElement): void => {
  const block = wrap.closest<HTMLElement>(".k2b-ste-block");
  const line = block?.querySelector<HTMLElement>(":scope > .k2b-ste-line");
  if (!block || !line || attached.has(wrap)) return;
  attached.add(wrap);
  const { cellAt, cellDisplayMap, chosenWrap, choices, fieldOf, selectionOffsets, tableHost, tableOf, textOf } = tools;
  const field = fieldOf(wrap);
  /** The frames lie above the cells and below the field. */
  const layer = wrap.ownerDocument.createElement("div");
  layer.className = "k2b-ste-references";
  layer.ariaHidden = "true";
  let areas: FormulaArea[] = [];

  const place = () =>
    view.requestMeasure({
      key: layer,
      read: () => {
        const box = wrap.getBoundingClientRect();
        return areas.map(({ r0, r1, c0, c1 }) => {
          // An empty header stays hidden.
          const first = (cellAt(wrap, r0, c0) ?? cellAt(wrap, r0 + 1, c0))?.parentElement!.getBoundingClientRect();
          const last = cellAt(wrap, r1, c1)?.parentElement!.getBoundingClientRect();
          // The line of the cell before belongs to the frame.
          return first && last
            ? {
                left: (first.left - box.left) / view.scaleX + wrap.scrollLeft - 1,
                top: (first.top - box.top) / view.scaleY - 1,
                width: (Math.max(first.right, last.right) - first.left) / view.scaleX + 1,
                height: (last.bottom - first.top) / view.scaleY + 1,
                // The first column stands above the others while they scroll.
                above: c0 === 0 && wrap.scrollLeft > 0,
              }
            : null;
        });
      },
      write: (places) => {
        places.forEach((at, index) => {
          const frame = layer.children[index] as HTMLElement | undefined;
          if (!frame) return;
          frame.hidden = !at;
          if (!at) return;
          const { left, top, width, height, above } = at;
          Object.assign(frame.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px` });
          frame.style.zIndex = above ? "2" : "";
        });
      },
    });

  const draw = () => {
    const choice = chosenWrap(view) === wrap && field.dataset.state ? choices.get(view) : undefined;
    const table = choice && tableOf(view);
    const writes = !!choice && !!(choice.edit || choice.composing);
    const shown =
      !choice || !table || !choice.a.r || !(writes || isSame(choice.a, choice.b))
        ? ""
        : writes
          ? textOf(field)
          : cellDisplayMap(tools.cellOf(table, choice.a)?.text ?? "").text;
    const read = view.state.facet(tableHost)?.formulas?.read;
    const isFormula = !!read && shown.startsWith("=");
    wrap.toggleAttribute("data-addresses", isFormula);
    const found = isFormula ? read(shown, table!, choice!.a.r) : [];
    // The same cells have the same color, so a cell never has two frames.
    const colors = new Map<string, number>();
    areas = [];
    const references = found.map(({ from, to, area }) => {
      const key = `${area.r0} ${area.r1} ${area.c0} ${area.c1}`;
      if (!colors.has(key)) {
        colors.set(key, (colors.size % COLORS) + 1);
        areas.push(area);
      }
      return { from, to, color: colors.get(key)! };
    });
    const input = line.querySelector<HTMLElement>(".k2b-ste-line-input");
    paint(wrap, writes ? [field, ...(input ? [input] : [])] : input ? [input] : [], references);
    if (!areas.length) return layer.remove();
    while (layer.children.length > areas.length) layer.lastElementChild!.remove();
    while (layer.children.length < areas.length) layer.append(wrap.ownerDocument.createElement("div"));
    [...colors.values()].forEach((color, index) => {
      const frame = layer.children[index] as HTMLElement;
      frame.dataset.color = String(color);
      frame.toggleAttribute("data-quiet", !writes);
    });
    if (!layer.isConnected) field.before(layer);
    place();
  };
  // Whatever chooses, writes or draws the table anew ends in its field.
  new MutationObserver(draw).observe(field, { attributeFilter: ["data-state"], characterData: true, childList: true, subtree: true });
  wrap.addEventListener("scroll", () => areas.length && place());

  // Before the links in the cells, which keep a press for themselves.
  block.addEventListener("mousedown", (event) => pressFormula(view, tools, wrap, event) && event.stopPropagation(), true);

  const forget = () => void pointed.delete(view);
  for (const name of ["beforeinput", "compositionstart"]) block.addEventListener(name, forget, true);
  block.addEventListener("mousedown", ({ target }) => (field.contains(target as Node) || line.contains(target as Node)) && forget(), true);
  block.addEventListener(
    "keydown",
    ({ key, altKey }) => {
      if (!["Alt", "Control", "Meta", "Shift"].includes(key) && !(altKey && key.startsWith("Arrow"))) forget();
    },
    true,
  );
  // The parentheses of a function are there already, so typing the last one goes past it.
  block.addEventListener(
    "beforeinput",
    (event) => {
      if (event.data !== ")" || event.inputType !== "insertText") return;
      const text = openFormula(view, tools, wrap)?.text ?? "";
      const [anchor, head] = selectionOffsets(field);
      if (anchor !== head || text[anchor] !== ")" || text.split("(").length > text.split(")").length) return;
      event.preventDefault();
      tools.placeSelection(field, anchor + 1);
    },
    true,
  );
  draw();
};
