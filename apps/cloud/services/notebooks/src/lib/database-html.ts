import { highlight } from "@k2b/stdlib";
import type { DatabaseRow } from "./database-block";
import { databaseMessages } from "./database-messages";
import { parseNoteIcon } from "./note-appearance";
import { KIND_ICONS, type NoteProperty, type NotePropertyValue, propertyValues } from "./note-properties";
import { propertyMessages } from "./property-messages";

/**
 * The markup of a database in a note. The server draws the note's first picture with it and the editor every later one,
 * so nothing moves when the editor takes over (`note-database.ts`).
 */

/** The height of every row, as `styles/note-database.port.css` sets it. Rows that are not drawn take their room by it. */
export const DATABASE_ROW_HEIGHT = 37;
/** Everything of the element that is not a row: the line above, the head and the row that adds a note. */
const FRAME_HEIGHT = 40 + 38;
const NEW_HEIGHT = 34;
/** The rows that the server draws at once; the editor asks for more when they come into view. */
export const DATABASE_FIRST_ROWS = 60;
/** The title is a column like the others, under a name that no property can have. */
export const TITLE_COLUMN = "$title";

export type DatabaseFrame = {
  /** The title of the note that the rows lie below. */
  title: string;
  columns: readonly NoteProperty[];
  total: number;
  locale: string;
  writable: boolean;
};
type RowOptions = Pick<DatabaseFrame, "columns" | "locale" | "writable"> & { noteHref: (id: string) => string };

const escape = highlight.escape;
const icon = (name: string, more = "") => `<i class="ti ti-${name}${more}" aria-hidden="true"></i>`;
const words = (locale: string) => databaseMessages.resolve([locale]).t;

export const databaseHeight = (total: number, writable: boolean) =>
  FRAME_HEIGHT + Math.max(1, total) * DATABASE_ROW_HEIGHT + (writable ? NEW_HEIGHT : 0);

const numeric = ({ kind }: NoteProperty) => kind === "number" || kind === "euro" || kind === "percent";
export const columnWidth = ({ kind }: NoteProperty) => (kind === "checkbox" ? 110 : 140);

/** The value of one cell, or nothing where the note has none. */
export const cellValue = (row: DatabaseRow, column: NoteProperty, locale: string): NotePropertyValue | undefined =>
  propertyValues(
    row.values.filter(({ key }) => key === column.key),
    [column],
    locale,
  )[0];

/** What stands in a cell, as its symbol does for the title. */
export const symbolHtml = (stored: string | null): string => {
  const symbol = parseNoteIcon(stored);
  return symbol?.kind === "emoji"
    ? `<span class="nb-db-sign" aria-hidden="true">${escape(symbol.emoji)}</span>`
    : icon(symbol ? escape(symbol.name) : "file-text", " nb-db-sign");
};

const cellHtml = (row: DatabaseRow, column: NoteProperty, { locale, writable }: RowOptions): string => {
  const value = cellValue(row, column, locale);
  const t = words(locale);
  const start = `<td role="gridcell" data-k="${escape(column.key)}"${numeric(column) ? ' data-num=""' : ""}`;
  if (column.kind === "checkbox" && !value?.unfit) {
    const on = value?.value === true;
    return `${start}><div>${
      value || writable
        ? `<span class="nb-db-box" role="img" aria-label="${escape(on ? t.on : t.off)}"${on ? ' data-on=""' : ""}>${on ? icon("check") : ""}</span>`
        : ""
    }</div></td>`;
  }
  const unfit = value?.unfit ? t.unfit({ kind: propertyMessages.resolve([locale]).t[column.kind] }) : "";
  return `${start}${unfit ? ` data-unfit="" title="${escape(unfit)}"` : ""}><div>${escape(value?.text ?? "")}</div></td>`;
};

export const rowHtml = (row: DatabaseRow, options: RowOptions): string => {
  const t = words(options.locale);
  const title = row.title || t.untitled;
  return `<td role="gridcell" data-k="${TITLE_COLUMN}"><div>${symbolHtml(row.icon)}<a class="nb-db-link"${row.title ? "" : ' data-untitled=""'} href="${escape(options.noteHref(row.id))}">${escape(title)}</a>${
    row.locked ? `<i class="ti ti-lock nb-db-lock" role="img" aria-label="${escape(t.locked)}" title="${escape(t.locked)}"></i>` : ""
  }</div>${
    options.writable
      ? `<button type="button" class="nb-db-dots" tabindex="-1" aria-haspopup="dialog" aria-label="${escape(t.row({ name: title }))}">${icon("dots")}</button>`
      : ""
  }</td>${options.columns.map((column) => cellHtml(row, column, options)).join("")}`;
};

export const headHtml = ({ columns, locale, writable }: Pick<DatabaseFrame, "columns" | "locale" | "writable">): string => {
  const t = words(locale);
  const cell = (key: string, sign: string, name: string, number = false) => {
    const inside = `${icon(sign)}<span>${escape(name)}</span>`;
    return `<th scope="col" role="columnheader" data-k="${escape(key)}"${number ? ' data-num=""' : ""}>${
      writable && key !== TITLE_COLUMN
        ? `<button type="button" class="nb-db-head" aria-haspopup="dialog">${inside}</button>`
        : `<div class="nb-db-head">${inside}</div>`
    }</th>`;
  };
  return `<tr role="row">${cell(TITLE_COLUMN, "file-text", t.title)}${columns.map((column) => cell(column.key, KIND_ICONS[column.kind], column.name, numeric(column))).join("")}</tr>`;
};

export const colsHtml = (columns: readonly NoteProperty[]): string =>
  `<col class="nb-db-first">${columns.map((column) => `<col style="width:${columnWidth(column)}px">`).join("")}`;
/** The width of all columns but the first, whose own one depends on the room (`note-database.port.css`). */
export const restWidth = (columns: readonly NoteProperty[]) => columns.reduce((sum, column) => sum + columnWidth(column), 0);

/** The room of rows that are not drawn. */
export const gapHtml = (rows: number, columns: number) =>
  rows > 0
    ? `<tr class="nb-db-gap" aria-hidden="true"><td colspan="${columns + 1}" style="height:${rows * DATABASE_ROW_HEIGHT}px"></td></tr>`
    : "";

export const emptyHtml = ({ columns, locale }: Pick<DatabaseFrame, "columns" | "locale">) =>
  `<tr class="nb-db-empty" role="row"><td role="gridcell" colspan="${columns.length + 1}">${escape(words(locale).empty)}</td></tr>`;

/** The whole element with its first rows. */
export const databaseHtml = (frame: DatabaseFrame, rows: readonly DatabaseRow[], noteHref: RowOptions["noteHref"]): string => {
  const { columns, total, locale, writable } = frame;
  const t = words(locale);
  const what = escape(t.what({ title: frame.title || t.untitled }));
  return `<div class="nb-db" data-height="${databaseHeight(total, writable)}"${writable ? ' data-writable=""' : ""}><div class="nb-db-bar"><p class="nb-db-what">${icon("database")}<span title="${what}">${what}</span></p><button type="button" class="nb-db-help" aria-haspopup="dialog" aria-label="${escape(t.help)}" title="${escape(t.help)}">${icon("help-circle")}</button>${
    writable ? `<button type="button" class="nb-db-new" data-nb-db-new="">${escape(t.new)}</button>` : ""
  }</div><div class="nb-db-scroll"><div class="nb-db-grid" style="--nb-db-rest:${restWidth(columns)}px"><table role="grid" aria-label="${what}" aria-rowcount="${total + 1}"><colgroup>${colsHtml(columns)}</colgroup><thead role="rowgroup">${headHtml(frame)}</thead><tbody role="rowgroup">${
    total === 0
      ? emptyHtml(frame)
      : rows
          .map(
            (row, index) =>
              `<tr role="row" aria-rowindex="${index + 2}" data-note="${escape(row.id)}">${rowHtml(row, { columns, locale, writable, noteHref })}</tr>`,
          )
          .join("") + gapHtml(total - rows.length, columns.length)
  }</tbody></table>${
    writable
      ? `<button type="button" class="nb-db-plus" aria-haspopup="dialog" aria-label="${escape(t.newColumn)}" title="${escape(t.newColumn)}">${icon("plus")}</button>`
      : ""
  }</div></div>${writable ? `<button type="button" class="nb-db-add" data-nb-db-new="">${icon("plus")}${escape(t.newNote)}</button>` : ""}</div>`;
};
