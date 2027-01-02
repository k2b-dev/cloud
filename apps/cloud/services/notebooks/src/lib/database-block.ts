/**
 * The table of a note's pages, as it stands in the note's text:
 *
 *     :::database
 *     columns: status, due
 *     :::
 *
 * The block names the keys of its columns and nothing else. What a property is called and which kind it has belongs to
 * the notebook, its value to the page, and which pages show is decided by the server (`service/note-database.ts`).
 * A line that is not known here stays in the block as it is.
 */

import { PROPERTY_KEY, type PropertyValue, type TextChange } from "@k2b/editor/markdown/lib/property-block";
import { directives } from "@k2b/editor/markdown/lib/query-blocks";
import type { NoteProperty } from "./note-properties";

/** One page as a row. `values` are as they are stored, by the key of their property. */
export type DatabaseRow = {
  id: string;
  title: string;
  icon: string | null;
  locked: boolean;
  values: PropertyValue[];
};

/** Some of the rows, in the order of the table, and what its columns can be. */
export type DatabasePage = {
  /** The title of the note whose pages these are. */
  title: string;
  /** The properties of the notebook, in their order. A column is one of them. */
  properties: NoteProperty[];
  rows: DatabaseRow[];
  /** All rows of the table that this person may see. */
  total: number;
  offset: number;
};

/** The rows of a note's database as Book, the PDF and the first view of the note draw them. */
export type DrawnDatabase = DatabasePage & {
  /** The rows of one page. */
  limit: number;
};

/** A page of the table in Book. */
export const DATABASE_PAGE_ROWS = 50;
/** The most rows that a PDF prints; a line below them says how many there are. */
export const DATABASE_PRINT_ROWS = 1000;
/** The most rows that one answer holds. */
export const DATABASE_ROWS_MAX = 500;

export type DatabaseBlock = { line: number; from: number; to: number; closed: boolean; columns: string[] };

const COLUMNS = /^[ \t]*columns[ \t]*:(.*)$/;

const columnsOf = (body: readonly string[]): string[] => {
  const line = body.find((text) => COLUMNS.test(text));
  const keys = (COLUMNS.exec(line ?? "")?.[1] ?? "").split(",").map((key) => key.trim());
  return [...new Set(keys.filter((key) => PROPERTY_KEY.test(key)))];
};

/** The databases that stand in a text. A note shows the first one. */
export const databaseBlocks = (markdown: string): DatabaseBlock[] =>
  directives(markdown)
    .filter(({ type }) => type === "database")
    .map(({ line, from, to, closed, body }) => ({ line, from, to, closed, columns: columnsOf(body) }));

/** The change that gives the block in `source` these columns. Every other line of it stays. */
export const changeColumns = (source: string, columns: readonly string[]): TextChange => {
  const written = columns.length > 0 ? `columns: ${columns.join(", ")}` : "columns:";
  const lines = source.split("\n");
  let from = lines[0]!.length + 1;
  for (const line of lines.slice(1)) {
    if (COLUMNS.test(line.replace(/\r$/, ""))) return { from, to: from + line.length, insert: written };
    from += line.length + 1;
  }
  const first = Math.min(lines[0]!.length + 1, source.length);
  return { from: first, to: first, insert: `${written}\n` };
};

/** The columns whose property still exists, in the order of the block. */
export const shownColumns = (columns: readonly string[], properties: readonly NoteProperty[]): NoteProperty[] =>
  columns.flatMap((key) => properties.find((property) => property.key === key) ?? []);

export const NEW_DATABASE = ":::database\ncolumns:\n:::";
