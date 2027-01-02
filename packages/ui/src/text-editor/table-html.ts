/** What a page without a browser shows of the tables in a text. */
import * as T from "./markdown-table";
import { textEditorMessages } from "./messages";
import { type GridText, gridHtml, lineHtml } from "./table";
import { hasHeader } from "./table-lines";

/**
 * The grid as a page without a browser shows it, for `tablesIn` of the same text. `editable` keeps the room of the add
 * buttons in a text the person may write in; they work once the editor has taken over. `formulas` adds the line above the
 * table, which the editor has with a host that calculates. A reader does not see it.
 */
export const tableGridHtml = (
  t: T.Table,
  options: {
    editable: boolean;
    formulas?: boolean;
    locale: string;
    cellHtml: (raw: string, table: T.Table, row: number, column: number) => string;
  },
): string => {
  const text = textEditorMessages.resolve([options.locale]).t;
  const labels: GridText = {
    cellLabel: (row, column, name) => text.cellLabel({ row, column, name }),
    actionLabel: (action) => text[action],
  };
  const grid = gridHtml(t, labels);
  // The cells have the same box as in the editor, their content, and nothing of what only editing needs. The labels in the
  // grid are escaped, so these patterns meet nothing else.
  const html = grid
    .replace(/<button[^>]*k2b-ste-grip.*?<\/button>|<div class="k2b-ste-field".*?<\/span>/g, "")
    .replace(/(?: data-r="\d+")? role="\w+"/g, "")
    .replace('class="k2b-ste-addColumn"', "$& disabled")
    .replace(
      / data-r="(\d+)" data-c="(\d+)"([^>]*>)/g,
      (_, r, c, rest) => rest + options.cellHtml(T.gridLine(t, Number(r))?.cells[c]?.text ?? "", t, Number(r), Number(c)),
    );
  const table = `<div class="k2b-ste-table" data-header="${hasHeader(t)}" data-readonly="${options.editable ? 0 : 1}">${html}</div>`;
  return options.formulas ? `<div class="k2b-ste-block">${lineHtml(labels, options.editable)}${table}</div>` : table;
};

/** What the bar above the editor says about the tables of `doc`, for a page without a browser; `null` when all are sound. */
export const tableCheck = (doc: string, locale: string): { text: string; detail: string; action: string } | null => {
  const { extraCells, missingSeparator } = T.inspectTableStructure(doc);
  if (!extraCells && !missingSeparator) return null;
  const { t } = textEditorMessages.resolve([locale]);
  return missingSeparator
    ? { text: t.checkTable, detail: t.checkSeparatorDetail, action: t.reviewMarkdown }
    : { text: t.checkTable, detail: t.checkTableDetail, action: t.completeColumns };
};
