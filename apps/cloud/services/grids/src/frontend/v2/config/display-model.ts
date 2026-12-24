import type { Field, FieldType } from "../model";

/**
 * How a table shows its records (slice 8, tab "Darstellung"): the record's name and title, the facts in a record's
 * head, what a tile shows and what places a record in a calendar. It is no schema change: it applies at once.
 * Fields are named by their ids.
 */
export type DisplaySettings = {
  /** What one record is called, such as "Ersatzteil": the words of "+ Ersatzteil". */
  recordName: string;
  title: string;
  facts: string[];
  tiles: { picture: string | null; fields: string[]; choice: string | null; sum: string | null };
  calendar: { start: string | null; end: string | null; color: string | null };
};

/** How many fields a tile shows under its title: the first quiet, the next two at its foot. */
export const TILE_FIELDS = 3;
/** How many facts a record's head shows beside its name. */
export const HEAD_FACTS = 3;

/**
 * The fields a setting may choose: a title is a text, a running number or a reference, a picture a file, a colour a
 * choice, a begin or end a date.
 */
export const fieldsOfType = (fields: readonly Field[], ...types: FieldType[]) => fields.filter((field) => types.includes(field.type));

/** The fields a tile or a head may show: everything a person can read in one line (no lists, no files). */
export const readableFields = (fields: readonly Field[]) => fields.filter((field) => field.type !== "list" && field.type !== "file");
