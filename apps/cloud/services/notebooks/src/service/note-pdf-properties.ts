import type { RequestActor } from "@k2b/cloud/server";
import { readProperties, withoutPeople } from "@k2b/editor/markdown/lib/property-block";
import { type PrintedValues, printedValues } from "../frontend/[id]/_components/head/note-head";
import { drawnInEditor, partsOf } from "../lib/drawn-parts";
import { type NoteProperty, type PropertyPeople, propertyAccounts, propertyLinks } from "../lib/note-properties";
import { noteAuthors } from "./activity";
import { listByShortIds } from "./attachments";
import { listBacklinks, listOutgoingLinks } from "./links";
import type { Note } from "./notes";
import { findableAccounts, loadPeople } from "./property-people";

/** Notes that a printed property names at most; a number tells of the others. */
const PRINTED_NOTES = 50;

/**
 * The text a PDF is made from, and what it does not say about its properties. A caller prints the text it sends, so only
 * the people of the saved note get their names, and others whom the caller finds elsewhere in Cloud. A caller who may not
 * see people (`mayNamePeople`) gets none of them.
 */
export const pdfProperties = async (params: {
  note: Note;
  markdown: string;
  properties: readonly NoteProperty[];
  namesPeople: boolean;
  actor: RequestActor;
  reader: { userId: string | null; serviceAccountId: string | null; boundNotebookId: string | null; bypassAccess: boolean };
  locale: string;
  timeZone: string;
}): Promise<PrintedValues & { markdown: string }> => {
  const { note, properties, reader } = params;
  const markdown = params.namesPeople ? params.markdown : withoutPeople(params.markdown);
  const values = readProperties(markdown);
  const kinds = new Set(properties.map(({ kind }) => kind));
  const needsParts = kinds.has("links") || kinds.has("files") || kinds.has("tasks");
  const { links, files: fileIds, tasks } = needsParts ? partsOf(drawnInEditor(markdown)) : { links: [], files: [], tasks: [] };
  const linkedIds = [...new Set([...(kinds.has("links") ? links : []), ...propertyLinks(values, properties)])];
  const accounts = propertyAccounts(values, properties);
  const people = async (): Promise<PropertyPeople> => {
    if (accounts.length === 0) return {};
    const saved = new Set(propertyAccounts(readProperties(note.contentMd ?? ""), properties));
    const others = accounts.filter((account) => !saved.has(account));
    return loadPeople([...accounts.filter((account) => saved.has(account)), ...(await findableAccounts(params.actor, others))]);
  };
  const [files, backlinks, outgoing, authors, known] = await Promise.all([
    kinds.has("files") && fileIds.length > 0 ? listByShortIds({ shortIds: fileIds, notebookId: note.notebookId }) : [],
    kinds.has("backlinks") ? listBacklinks({ noteId: note.id, ...reader, limit: PRINTED_NOTES }) : { items: [], total: 0 },
    linkedIds.length > 0 ? listOutgoingLinks({ noteId: note.id, shortIds: linkedIds, ...reader, limit: linkedIds.length }) : [],
    kinds.has("updated") ? noteAuthors({ noteId: note.id }) : null,
    people(),
  ]);
  const printed = printedValues(
    {
      createdAt: note.createdAt,
      change: { by: authors?.lastEditedBy ?? null, at: note.updatedAt },
      backlinks: backlinks.items,
      backlinksTotal: backlinks.total,
      outgoing,
      files: files.length,
      fileNames: files.map(({ filename }) => filename),
      tasks: { done: tasks.filter(({ done }) => done).length, total: tasks.length },
      people: known,
      properties,
    },
    { now: new Date().toISOString(), timeZone: params.timeZone, locale: params.locale },
  );
  return { ...printed, markdown };
};
