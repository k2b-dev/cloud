import { sql } from "@k2b/cloud";
import { readProperties } from "@k2b/editor/markdown/lib/property-block";
import type { NoteProperty } from "../lib/note-properties";

export type ReferenceProperty = Pick<NoteProperty, "key" | "kind">;

/**
 * The properties of a notebook whose values are tags or links, for the indexes that count them like those in a text. Only
 * a note with words in a property asks for them, so every other note is saved with no further statement.
 */
export const referenceProperties = async (
  notebookId: string,
  contentMd: string | null,
  db: typeof sql = sql,
): Promise<ReferenceProperty[]> =>
  readProperties(contentMd ?? "").some(({ value }) => typeof value === "string")
    ? [
        ...(await db<ReferenceProperty[]>`
          SELECT key, kind FROM notebooks.note_properties
          WHERE notebook_id = ${notebookId}::uuid AND kind IN ('tags', 'link')
        `),
      ]
    : [];
