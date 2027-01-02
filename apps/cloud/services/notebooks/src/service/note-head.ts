import { logger } from "@k2b/cloud/services";
import { noteTags } from "@k2b/editor/markdown/lib/note-tags";
import { type PropertyValue, readProperties, withoutPeople } from "@k2b/editor/markdown/lib/property-block";
import type { NoteAuthors, NotebookActivityActor } from "../lib/activity-actions";
import { drawnInEditor, partsOf } from "../lib/drawn-parts";
import {
  countWords,
  extractHeadingLines,
  hasOwnContents,
  isTitled,
  LINKED_NOTES_MAX,
  type NoteParts,
  type NoteTask,
  type OutlineItem,
  outlineSections,
} from "../lib/note-insights";
import { type NoteProperty, type PropertyPeople, propertyLinks } from "../lib/note-properties";
import type { Attachment } from "./attachments";
import { notebooksService } from "./index";
import type { Backlink } from "./links";
import { listUnchecked } from "./note-property-definitions";
import type { Note, NoteVersion } from "./notes";
import { peopleOf } from "./property-people";

const log = logger("notebooks:note-head");

export type NoteActivitySnapshot = {
  data: {
    id: string;
    actor: NotebookActivityActor;
    action: string;
    metadata: Record<string, unknown>;
    occurrenceCount: number;
    lastOccurredAt: string;
  }[];
  nextCursor: string | null;
};
export const NOTE_ACTIVITY_PAGE = 10;

/**
 * Notes that link here, in the first picture: the most one page of the API returns (`PaginationQuerySchema`'s `per_page`
 * maximum). The list loads further ones page by page.
 */
export const NOTE_LINKS_PAGE = 100;
/** Versions the panel of the last change shows; the rest are in the version history. */
const NOTE_VERSIONS_SHOWN = 3;
/** "Changed since yesterday" compares with the newest version older than this. */
const CHANGED_SINCE_MS = 24 * 60 * 60 * 1000;

export type PublicAttachment = Omit<Attachment, "shortId">;

/** What stands under a note's title: its last change, links, files and tasks, each with its panel's list, its tags and its contents. */
export type NoteHeadData = {
  noteId: string;
  createdAt: string;
  updatedAt: string;
  noteAuthors: NoteAuthors;
  /** The newest activity, or null when it could not be read: its place offers to try again. */
  initialActivity: NoteActivitySnapshot | null;
  /** The headings below the title; `anchor` is the heading's place in Book's page. */
  tocItems: (OutlineItem & { anchor?: string })[];
  /** The note begins with its title (`titleLines`), which `tocItems` marks; an empty one is not in them. */
  titled: boolean;
  /** The text has contents of its own (`:::toc`). */
  ownContents: boolean;
  tasks: NoteTask[];
  /** The tags of the text, lowercased, in its order. */
  tags: string[];
  /** The properties of the notebook, in their order. */
  properties: NoteProperty[];
  /** The values of this note, by the keys of them; also such as no property of the notebook stands for any more. */
  propertyValues: PropertyValue[];
  /** The people in them by their account, as they are called today; `null` for an account that no longer exists. */
  people: PropertyPeople;
  words: number;
  /** How much room the text takes, in bytes. */
  textBytes: number;
  /** The files the text names, by their short ids, also those that do not exist here. */
  fileIds: string[];
  /** The ones of them that this notebook has. */
  attachments: PublicAttachment[];
  /** The first page of the readable notes that link here; `backlinksTotal` counts them all. */
  backlinks: Backlink[];
  backlinksTotal: number;
  /** The notes the text and the properties name, by their short ids, also those the reader cannot open. */
  linkedIds: string[];
  /** The readable ones of them. */
  outgoing: Backlink[];
  /** The newest versions, for those who may write; the server opens versions for no one else. */
  versions: { items: Pick<NoteVersion, "id" | "createdAt" | "contributors">[]; total: number } | null;
  /** Each section of the newest version older than a day; null without one, "failed" when it could not be read. */
  yesterday: { id: string; digest: string }[] | null | "failed";
};

/** Reads what stands under the title of a note the caller has checked the reader may open. */
export const loadNoteHead = async (params: {
  requestId: string;
  note: Note;
  notebookShortId: string;
  /** The reader may write in this notebook, also where the note is locked. */
  canWrite: boolean;
  userId: string;
  bypassAccess: boolean;
  /** The reader may see who stands in the properties (`mayNamePeople`, service/access.ts). */
  namesPeople: boolean;
  /** Book's page of the note: the places of its headings, by their source line, and what it drew. Else the editor draws it. */
  book?: { headings: readonly { id: string; line?: number }[]; parts: NoteParts };
}): Promise<NoteHeadData> => {
  const { note } = params;
  const { note: notes, attachment, activity } = notebooksService;
  const reader = { userId: params.userId, bypassAccess: params.bypassAccess };
  /** A part that fails leaves the note open and says so in its own place. */
  const failed = (part: string) => (error: unknown) => {
    log.error("A part under the title failed", { requestId: params.requestId, part, error });
    return null;
  };
  const { links, files: fileIds, tasks } = params.book?.parts ?? partsOf(drawnInEditor(note.contentMd));
  const propertyValues = readProperties((params.namesPeople ? note.contentMd : withoutPeople(note.contentMd ?? "")) ?? "");
  const definitions = listUnchecked(note.notebookId);
  // Only a note with values waits for what they are; for every other one this runs beside the rest.
  const named = propertyValues.length > 0 ? await definitions : [];
  const linkedIds = [...new Set([...links, ...propertyLinks(propertyValues, named)])];
  const [files, backlinks, outgoing, noteAuthors, latest, versions, before, properties, people] = await Promise.all([
    fileIds.length > 0 ? attachment.listByShortIds({ shortIds: fileIds, notebookId: note.notebookId }) : [],
    notes.backlinks.list({ noteId: note.id, ...reader, limit: NOTE_LINKS_PAGE }),
    notes.outgoingLinks.list({ noteId: note.id, shortIds: linkedIds.slice(0, LINKED_NOTES_MAX), ...reader, limit: LINKED_NOTES_MAX }),
    activity.noteAuthors({ noteId: note.id }).catch(failed("authors")),
    activity.list({ notebookId: note.notebookId, noteId: note.id, ...reader, limit: NOTE_ACTIVITY_PAGE }).catch(failed("activity")),
    params.canWrite
      ? notes.versions.list({ noteId: note.id, pagination: { page: 1, perPage: NOTE_VERSIONS_SHOWN, offset: 0 } }).catch(failed("versions"))
      : null,
    notes.versions
      .latestBefore({ noteId: note.id, before: new Date(Date.now() - CHANGED_SINCE_MS) })
      .then(
        (version) =>
          version &&
          outlineSections(version.contentMd, extractHeadingLines(version.contentMd), []).map(({ id, digest }) => ({ id, digest })),
      )
      .catch((error: unknown) => {
        failed("yesterday")(error);
        return "failed" as const;
      }),
    definitions,
    peopleOf(propertyValues, named),
  ]);
  const headings = extractHeadingLines(note.contentMd);
  const anchors = new Map(params.book?.headings.map(({ id, line }) => [line, id]));
  return {
    noteId: note.shortId,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    // Without its people the line tells only the time.
    noteAuthors: noteAuthors ?? { createdBy: null, lastEditedBy: null },
    initialActivity: latest && {
      data: latest.items.map(({ id, actor, action, metadata, occurrenceCount, lastOccurredAt }) => ({
        id,
        actor,
        action,
        metadata,
        occurrenceCount,
        lastOccurredAt,
      })),
      nextCursor: latest.nextCursor,
    },
    tocItems: outlineSections(note.contentMd, headings, tasks).flatMap((item, index) => {
      if (!params.book) return item;
      const anchor = anchors.get(headings[index]!.line);
      // A heading Book does not draw, such as one inside a block, cannot be opened there.
      return anchor === undefined ? [] : { ...item, anchor };
    }),
    titled: isTitled(note.contentMd),
    ownContents: hasOwnContents(note.contentMd),
    tasks,
    tags: noteTags(note.contentMd),
    properties,
    propertyValues,
    people,
    words: countWords(note.contentMd),
    textBytes: Buffer.byteLength(note.contentMd ?? ""),
    fileIds,
    attachments: files.map((file) => ({
      id: file.shortId,
      notebookId: params.notebookShortId,
      filename: file.filename,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      kind: file.kind,
      createdBy: file.createdBy,
      createdAt: file.createdAt,
    })),
    backlinks: backlinks.items,
    backlinksTotal: backlinks.total,
    linkedIds,
    outgoing,
    versions: versions && {
      items: versions.versions.map(({ id, createdAt, contributors }) => ({ id, createdAt, contributors })),
      total: versions.total,
    },
    yesterday: before,
  };
};
