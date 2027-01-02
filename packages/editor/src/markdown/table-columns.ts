/**
 * Suggestions for the cells that a formula can use, in a cell of a table: its columns by title or letter, and the cells
 * above. They show wherever such a name fits (see `suggestionsAt`), and never inside a text or behind a finished number.
 */
import type { Completion, CompletionContext, CompletionResult } from "@codemirror/autocomplete";
import { withIcon } from "@k2b/editor/markdown";
import { i18n } from "@k2b/stdlib";
import { displayCell, escapeCell, gridLine } from "@k2b/ui/text-editor/model";
import { writeTitle } from "../formula-references";
import { columnLetters } from "../formula-syntax";
import { formulaSection, pageLanguage, suggestionsAt, type WaitingCompletion } from "./_lib/formula-caret";

const messages = i18n.define({
  baseLocale: "en",
  messages: {
    en: {
      column: (letters: string) => `column ${letters}`,
      above: "the cell above",
      allAbove: "the cells above",
      sumAbove: "sum of the cells above",
    },
    de: {
      column: (letters) => `Spalte ${letters}`,
      above: "die Zelle darüber",
      allAbove: "die Zellen darüber",
      sumAbove: "Summe der Zellen darüber",
    },
  },
});

/** A number, an amount, or a formula. */
const calculates = (text: string) => /^(?:=|[^\p{L}\d]*\d)/u.test(text);

export const tableColumnCompletionSource = (context: CompletionContext): CompletionResult | null => {
  const at = suggestionsAt(context);
  if (!at) return null;
  const { table, titles, row, column, typed, quoted, complete, place } = at;
  const { t } = messages.resolve(pageLanguage());
  const options: WaitingCompletion[] = [];
  const add = (section: "suggested" | "columns", icon: string, label: string, detail: string, text: string) => {
    if (text.toLowerCase() === typed) return;
    const option: Completion = { label, detail, type: "property", section: formulaSection(section, typed), apply: escapeCell(text) };
    options.push({ ...withIcon(option, icon), ...(complete ? { waits: true } : {}) });
  };
  const own = columnLetters(column);
  // Titles win over addresses, and then a plain address means the column of that title.
  const plain = (address: string) => !titles.some((title) => title.toLowerCase() === address.toLowerCase());
  if (row > 1 && !quoted) {
    const above = Array.from({ length: row - 1 }, (_, index) => displayCell(gridLine(table, index + 1)?.cells[column]?.text ?? ""));
    const all = `${own}2:${own}${row}`;
    const many = above.filter(calculates).length > 1 && calculates(above.at(-1)!);
    if (many && at.text.trim() === "=") add("suggested", "ti-sum", `SUM(${all})`, t.sumAbove, `SUM(${all})`);
    else if (many && place.call?.list && all.toLowerCase().startsWith(typed)) add("suggested", "ti-table", all, t.allAbove, all);
    const one = `${own}${row}`;
    if (plain(one) && one.toLowerCase().startsWith(typed)) add("suggested", "ti-table", one, t.above, one);
  }
  for (const [index, title] of titles.entries()) {
    const letters = columnLetters(index);
    if (!title.toLowerCase().startsWith(typed) && (quoted || letters.toLowerCase() !== typed)) continue;
    // The first of two equal titles answers to the name.
    const named = title && titles.findIndex((other) => other.toLowerCase() === title.toLowerCase()) === index;
    if (named) add("columns", "ti-columns-3", title, t.column(letters), writeTitle(title));
    else if (!quoted && (place.call?.list || plain(letters)))
      add("columns", "ti-columns-3", title || letters, t.column(letters), place.call?.list ? `${letters}:${letters}` : letters);
  }
  if (!options.length) return null;
  return {
    from: at.from,
    to: context.pos,
    options,
    filter: false,
    update: (_result, _from, _to, context) => tableColumnCompletionSource(context),
  };
};
