import type { Completion, CompletionContext, CompletionSection } from "@codemirror/autocomplete";
import type { EditorState } from "@codemirror/state";
import { i18n } from "@k2b/stdlib";
import { tablesIn } from "@k2b/ui/text-editor";
import { cellDisplayMap, gridLine, rowCount, type Table } from "@k2b/ui/text-editor/model";
import { titlesIn } from "../../formula-references";
import { type FormulaPlace, meaningOf, readFormula, titleColumns } from "../../formula-syntax";
import { isTableRow, splitTableLineCells } from "./table-cell";

export const pageLanguage = () => [typeof document === "undefined" ? "en" : document.documentElement.lang || "en"];

/** The formula in a cell of a table around a place in the text, and what fits at that place. */
export type FormulaCaret = {
  text: string;
  caret: number;
  place: FormulaPlace;
  table: Table;
  titles: string[];
  row: number;
  column: number;
  /** Where a place of the formula stands in the text. */
  position: (at: number) => number;
};
export const formulaAtCaret = (state: EditorState, pos: number): FormulaCaret | null => {
  // Cheap first: most keys are typed outside of tables.
  const line = state.doc.lineAt(pos);
  if (!isTableRow(line.text)) return null;
  const column = splitTableLineCells(line.text).findIndex((cell) => cell.fromInLine <= pos - line.from && pos - line.from <= cell.toInLine);
  const cell = splitTableLineCells(line.text)[column];
  if (!cell || !/^\s*=/.test(cell.text)) return null;
  const start = line.from + cell.fromInLine + cell.text.indexOf("=");
  if (pos <= start) return null;
  const table = tablesIn(state).find((table) => pos >= table.from && pos <= table.to);
  if (!table) return null;
  const row = Array.from({ length: rowCount(table) }, (_, row) => row).find((row) => gridLine(table, row)?.from === line.from);
  if (!row) return null;
  const { text, offsets } = cellDisplayMap(state.sliceDoc(start, Math.max(pos, line.from + cell.fromInLine + cell.text.trimEnd().length)));
  const caret = offsets.findIndex((offset) => offset >= pos - start);
  return {
    text,
    caret,
    place: readFormula(text).at(caret),
    table,
    titles: titlesIn(table.lines[0]?.cells, table.columns),
    row,
    column,
    position: (at) => start + offsets[at]!,
  };
};

/**
 * Whether to suggest something, and for which word. After an operator the person often points at a cell or types a number,
 * and a list would lie over the cells: it waits there for a letter, or for the key that asks for it.
 */
export const suggestionsAt = (context: CompletionContext) => {
  const formula = formulaAtCaret(context.state, context.pos);
  if (!formula) return null;
  const { place, text, caret, titles } = formula;
  const begins = /[=(,;]\s*$/.test(text.slice(0, caret)) && (place.call || !text.slice(1, caret).trim());
  if (!place.word && !(place.free && !place.rangeFrom && (begins || context.explicit))) return null;
  const typed = place.word?.text ?? "";
  // What already means a column or a cell stays as it is, so Enter goes on and replaces nothing.
  const complete =
    !typed ||
    (!!place.word &&
      !place.word.quoted &&
      meaningOf({ kind: "col", name: typed, quoted: false, from: 0, to: 0 }, titleColumns(titles), titles.length) !== null);
  return {
    ...formula,
    typed: typed.toLowerCase(),
    quoted: !!place.word?.quoted,
    complete,
    from: formula.position(place.word?.from ?? caret),
  };
};

const headings = i18n.define({
  baseLocale: "en",
  messages: {
    en: { suggested: "Suggestion", columns: "Columns", common: "Often used", functions: "All functions" },
    de: { suggested: "Vorschlag", columns: "Spalten", common: "Oft gebraucht", functions: "Alle Funktionen" },
  },
});
const RANKS = ["suggested", "columns", "common", "functions"] as const;
/** The groups of the list, with a heading as long as nobody typed a word. */
export const formulaSection = (name: (typeof RANKS)[number], typed: string): CompletionSection => ({
  name: `formula-${name}`,
  rank: RANKS.indexOf(name),
  header: () => {
    const heading = document.createElement("div");
    heading.className = "cm-formula-heading";
    heading.setAttribute("role", "presentation");
    heading.hidden = !!typed;
    heading.textContent = headings.resolve(pageLanguage()).t[name];
    return heading;
  },
});

/** No entry is chosen beforehand, so Enter and Tab keep what the person typed until they pick one. */
export type WaitingCompletion = Completion & { waits?: true };
