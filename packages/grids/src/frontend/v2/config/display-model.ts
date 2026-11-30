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
  tiles: { picture: string | null; fields: string[]; choice: string | null };
  calendar: { start: string | null; end: string | null; color: string | null };
};

/** How many fields a tile shows under its title: the first quiet, the next two at its foot. */
export const TILE_FIELDS = 3;
/** How many facts a record's head shows beside its name. */
export const HEAD_FACTS = 3;

/** Whether a field shows in the form, and whether it must be filled there. */
export type FormVisibility = "required" | "visible" | "internal";
export const FORM_VISIBILITIES: readonly FormVisibility[] = ["required", "visible", "internal"];

/** The form of a table (tab "Formular"): the public link and its limits, and every field's place in the form. */
export type FormSettings = {
  public: boolean;
  /** The public address, shown to copy. */
  link: string;
  /** Submissions per address and hour. */
  rate: number;
  thanks: string;
  /** The form's title and the line under it, as the preview shows them. */
  heading: { title: string; text: string };
  fields: { id: string; visibility: FormVisibility; placeholder?: string; default?: string }[];
};

/** The fields a setting may choose: a title is a text, a picture a file, a colour a choice, a begin or end a date. */
export const fieldsOfType = (fields: readonly Field[], ...types: FieldType[]) => fields.filter((field) => types.includes(field.type));

/** The fields a tile or a head may show: everything a person can read in one line (no lists, no files). */
export const readableFields = (fields: readonly Field[]) => fields.filter((field) => field.type !== "list" && field.type !== "file");
