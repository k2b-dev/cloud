import { sql } from "@k2b/cloud";
import { extractNamedDataProperties, type NamedDataProperties } from "@k2b/editor/markdown/lib/named-blocks";
import { PROPERTY_BLOCK_NAME, readProperties } from "@k2b/editor/markdown/lib/property-block";

/**
 * The properties in the data blocks of a note, always computed from its text alone. A text that cannot be read as
 * Markdown has none. The note's own properties stand among them under a name that no data block, and so no query, can
 * give (`note-property-definitions.ts` counts them).
 */
export const dataPropertiesForContent = (contentMd: string | null | undefined): NamedDataProperties => {
  const own = readProperties(contentMd ?? "").map(({ key, value }) => [key, value] as const);
  const properties: NamedDataProperties = own.length > 0 ? { [PROPERTY_BLOCK_NAME]: Object.fromEntries(own) } : {};
  try {
    return { ...properties, ...extractNamedDataProperties(contentMd).properties };
  } catch {
    return properties;
  }
};

/**
 * Repair the rebuildable projection only if the note still contains the
 * Markdown from which it was derived. A concurrent save therefore always wins.
 */
export const repairNoteDataProperties = async (params: { noteId: string; contentMd: string | null }): Promise<boolean> => {
  const properties = dataPropertiesForContent(params.contentMd);
  const result = await sql`
    UPDATE notebooks.notes
    SET data_properties = ${properties}::jsonb
    WHERE id = ${params.noteId}::uuid
      AND content_md IS NOT DISTINCT FROM ${params.contentMd}
      AND data_properties IS DISTINCT FROM ${properties}::jsonb
  `;
  return result.count > 0;
};
