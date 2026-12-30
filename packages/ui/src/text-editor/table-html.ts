/** What a page without a browser shows of the tables in a text. */
import * as T from "./markdown-table";
import { textEditorMessages } from "./messages";
import { gridHtml } from "./table";
import { hasHeader } from "./table-lines";

/**
 * The grid as a page without a browser shows it, for `tablesIn` of the same text. `editable` keeps the room of the add
 * buttons in a text the person may write in; they work once the editor has taken over.
 */
export const tableGridHtml = (
  t: T.Table,
  options: { editable: boolean; locale: string; cellHtml: (raw: string, table: T.Table, row: number, column: number) => string },
): string => {
  const text = textEditorMessages.resolve([options.locale]).t;
  const html = gridHtml(
    t,
    { cellLabel: (row, column, name) => text.cellLabel({ row, column, name }), actionLabel: (action) => text[action] },
    (raw, row, column) => options.cellHtml(raw, t, row, column),
  );
  return `<div class="k2b-ste-table" data-header="${hasHeader(t)}" data-readonly="${options.editable ? 0 : 1}">${html}</div>`;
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
