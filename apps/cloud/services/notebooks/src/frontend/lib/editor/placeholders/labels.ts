/**
 * In a template a placeholder such as `{{date+14}}` shows as a label with its name in the person's language. The label
 * stands for the whole source: the caret steps over it, and Backspace takes it in one go. A press opens its list
 * (`PlaceholderPanel.tsx`). Code keeps its text, as the server leaves placeholders in code alone.
 */
import { syntaxTree } from "@codemirror/language";
import { type EditorState, type Extension, type Range, RangeSet, type Transaction } from "@codemirror/state";
import { Decoration, type EditorView, type WidgetType } from "@codemirror/view";
import {
  type CursorZoneState,
  cursorZoneStateField,
  type DecorateBody,
  escapeHtml,
  HtmlWidget,
  mapHtmlText,
  revealedSelection,
  selectionIntersectsRange,
} from "@k2b/editor/markdown";
import { tablesIn } from "@k2b/ui/text-editor";
import type { Table } from "@k2b/ui/text-editor/model";
import { mayHavePlaceholders, type Placeholder, placeholdersIn } from "../../../../lib/placeholders";
import type { CellPresentation } from "../tag-inline";
import { placeholderLabel, placeholderMessages } from "./words";

export const PLACEHOLDER_LABEL = ".nb-placeholder";

/** Where the source of a label stands now, or nothing when the text there is another one by now. */
type Find = (view: EditorView) => { from: number; to: number } | undefined;
const places = new WeakMap<Element, Find>();
export const placeOfLabel = (label: Element, view: EditorView) => places.get(label)?.(view);
export const placeholderOfLabel = (label: HTMLElement): Placeholder | undefined =>
  placeholdersIn(label.dataset.placeholder ?? "")[0]?.placeholder;

/** `place` is a label's own attribute: the level of its heading, or where its source starts in a table cell or notice. */
const labelHtml = (source: string, placeholder: Placeholder, locale: string, place = ""): string => {
  const name = placeholderLabel(placeholder, locale);
  const { t } = placeholderMessages.resolve([locale]);
  return `<button type="button" class="nb-placeholder" contenteditable="false" data-placeholder="${escapeHtml(source)}" aria-haspopup="dialog" aria-label="${escapeHtml(t.changeNamed({ name }))}" title="${escapeHtml(t.filledIn)}"${place}>${escapeHtml(name)}</button>`;
};

const connectLabel = (label: HTMLElement, startOf: (view: EditorView) => number | undefined) => {
  const source = label.dataset.placeholder!;
  // The caret and the table's own field stay where they are; the panel takes the focus.
  label.onmousedown = (event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  label.onkeydown = (event) => event.stopPropagation();
  places.set(label, (view) => {
    const from = startOf(view);
    if (from === undefined || view.state.sliceDoc(from, from + source.length) !== source) return;
    return { from, to: from + source.length };
  });
};

class Label extends HtmlWidget {
  constructor(
    private source: string,
    private placeholder: Placeholder,
    private locale: string,
    private heading: number,
  ) {
    super();
  }

  override html() {
    return labelHtml(this.source, this.placeholder, this.locale, this.heading ? ` data-heading="${Math.min(this.heading, 3)}"` : "");
  }

  protected override connect(label: HTMLElement) {
    connectLabel(label, (view) => view.posAtDOM(label));
  }

  override eq(other: WidgetType) {
    return other instanceof Label && other.source === this.source && other.locale === this.locale && other.heading === this.heading;
  }

  override ignoreEvent() {
    return true;
  }
}

export const isCode = (state: EditorState, pos: number, side: -1 | 1): boolean => {
  for (let node = syntaxTree(state).resolveInner(pos, side); ; node = node.parent) {
    if (node.name === "FencedCode" || node.name === "CodeBlock" || node.name === "InlineCode") return true;
    if (!node.parent) return false;
  }
};

/** What hides before the text of a heading. */
export const HEADING_MARK = /^ {0,3}(#{1,6})[ \t]+/;

const findLabels = (state: EditorState, locale: string): CursorZoneState => {
  const labels: Range<Decoration>[] = [];
  const ranges: { from: number; to: number }[] = [];
  const caret = revealedSelection(state)?.main;
  for (const { from, to, placeholder } of placeholdersIn(state.doc.toString())) {
    // Without its outer signs: the caret stands in there only while a person still types the name, as the editor has closed
    // the braces by then. Until they are done the source shows; a finished label is stepped over.
    const inner = { from: from + 1, to: to - 1 };
    ranges.push(inner);
    if (isCode(state, from, 1) || (caret?.empty && selectionIntersectsRange(caret, inner.from, inner.to))) continue;
    // The label stands beside the heading's own text, so it takes the size from here.
    const heading = HEADING_MARK.exec(state.doc.lineAt(from).text)?.[1]!.length ?? 0;
    labels.push(Decoration.replace({ widget: new Label(state.sliceDoc(from, to), placeholder, locale, heading) }).range(from, to));
  }
  const decorations = labels.length > 0 ? RangeSet.of(labels) : Decoration.none;
  return { decorations, atomicDecorations: decorations, ranges, hasSyntax: ranges.length > 0 };
};

/** An edit makes or ends a placeholder, or makes code of it; other words leave the labels alone. */
const mightAffect = (tr: Transaction): boolean => {
  let might = false;
  tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
    if (might) return;
    const line = tr.state.doc.lineAt(fromB);
    might =
      /[{}`~]/.test(inserted.toString()) ||
      /[{}`~]/.test(tr.startState.doc.sliceString(fromA, toA)) ||
      mayHavePlaceholders(line.text) ||
      (toB > line.to && mayHavePlaceholders(tr.state.doc.lineAt(toB).text));
  });
  return might;
};

/** The labels in the lines of a template. */
export const placeholderLabels = (locale: string): Extension =>
  cursorZoneStateField((state) => findLabels(state, locale), { changesMightAffectSyntax: mightAffect });

// A notice and a table cell are drawn as HTML. The labels go into the finished text, so its formatting stays.
const drawLabels = (locale: string, body: string, raw: string, start?: number): string => {
  if (!mayHavePlaceholders(raw)) return body;
  const literal = Array.from(raw.matchAll(/(`+)[^`\n](?:[^\n]*?[^`\n])?\1(?!`)|\[[^\]\n]+\]\([^)\n]+\)/g));
  const found = placeholdersIn(raw).filter(
    ({ from }) => !literal.some(({ index, 0: text }) => index <= from && from < index + text.length),
  );
  const place = (at: number) => ` data-offset="${at}"${start === undefined ? "" : ` data-from="${start + at}"`}`;
  let next = 0;
  let equal = true;
  const html = mapHtmlText(body, /^<(?:code|pre|a|button)[\s>]/, (text) => {
    let drawn = "";
    let last = 0;
    for (const { from, to } of placeholdersIn(text)) {
      const match = found[next++];
      const source = text.slice(from, to);
      if (!match || raw.slice(match.from, match.to) !== source) {
        equal = false;
        continue;
      }
      drawn += escapeHtml(text.slice(last, from)) + labelHtml(source, match.placeholder, locale, place(match.from));
      last = to;
    }
    return last ? drawn + escapeHtml(text.slice(last)) : null;
  });
  // Where the drawing leaves one out or adds one, a label could change another placeholder than the one it shows.
  return equal && next === found.length ? html : body;
};

/** Draws the labels after `inner` has drawn what every note has, such as its tags. */
export const labelledBody = (inner: DecorateBody, locale: () => string): DecorateBody => ({
  html: (body, raw, start) => drawLabels(locale(), inner.html(body, raw, start), raw, start),
  connect: (body) => {
    inner.connect(body);
    for (const label of body.querySelectorAll<HTMLElement>(PLACEHOLDER_LABEL)) connectLabel(label, () => Number(label.dataset.from));
  },
});

const cellIn = (table: Table, row: number, column: number) => table.lines[row === 0 ? 0 : row + 1]?.cells[column];

/** What draws a cell and connects it, with the labels added. Every edit may move a cell, so its place is looked up. */
export const labelledCells = <Cells extends CellPresentation>(cells: Cells, locale: () => string): Cells => ({
  ...cells,
  cellHtml: (raw, table, row, column) => {
    const html = cells.cellHtml(raw, table, row, column);
    return !raw.startsWith("=") && cellIn(table, row, column) ? drawLabels(locale(), html, raw) : html;
  },
  connectCell: (element) => {
    cells.connectCell(element);
    for (const label of element.querySelectorAll<HTMLElement>(PLACEHOLDER_LABEL))
      connectLabel(label, (view) => {
        const wrap = label.closest<HTMLElement>(".k2b-ste-table");
        const cell = label.closest<HTMLElement>(".k2b-ste-cell");
        if (!wrap || !cell) return;
        const start = view.posAtDOM(wrap);
        const table = tablesIn(view.state).find(({ from }) => from === start);
        const place = table && cellIn(table, Number(cell.dataset.r), Number(cell.dataset.c));
        return place && place.from + Number(label.dataset.offset);
      });
  },
});
