import { logger } from "@k2b/cloud/services";
import type { NoteAuthors, NotebookActivityActor } from "../lib/activity-actions";
import { readNoteText } from "../lib/note-code";
import { countWords, extractHeadingLines, hasOwnContents, type NoteTask, type OutlineItem, outlineSections } from "../lib/note-insights";
import { extractNoteLinks } from "../lib/note-links";
import { extractOutline, extractTasks } from "../lib/note-tasks";
import type { Attachment } from "./attachments";
import { notebooksService } from "./index";
import type { Backlink } from "./links";
import type { Note, NoteVersion } from "./notes";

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
 * Links a note lists in each direction: the most one page of the API returns (`PaginationQuerySchema`'s `per_page`
 * maximum). The list loads further backlinks page by page.
 */
export const NOTE_LINKS_PAGE = 100;
/** Versions the panel of the last change shows; the rest are in the version history. */
const NOTE_VERSIONS_SHOWN = 3;
/** "Changed since yesterday" compares with the newest version older than this. */
const CHANGED_SINCE_MS = 24 * 60 * 60 * 1000;

export type PublicAttachment = Omit<Attachment, "shortId">;

/** What stands under a note's title: its last change, links, files and tasks, and its contents, each with its panel's list. */
export type NoteHeadData = {
  noteId: string;
  createdAt: string;
  updatedAt: string;
  noteAuthors: NoteAuthors;
  /** The newest activity, or null when it could not be read: its place offers to try again. */
  initialActivity: NoteActivitySnapshot | null;
  /** The headings below the title; `anchor` is the heading's place in Book's page. */
  tocItems: (OutlineItem & { anchor?: string })[];
  /** The text has contents of its own (`:::toc`). */
  ownContents: boolean;
  tasks: NoteTask[];
  words: number;
  /** The files the text names, by their short ids, also those that do not exist here. */
  fileIds: string[];
  /** The ones of them that this notebook has. */
  attachments: PublicAttachment[];
  /** The first page of the readable notes that link here; `backlinksTotal` counts them all. */
  backlinks: Backlink[];
  backlinksTotal: number;
  /** The notes the text names, by their short ids, also those the reader cannot open. */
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
  /** The places of the headings in Book's page, by their source line. */
  anchors?: readonly { id: string; line?: number }[];
}): Promise<NoteHeadData> => {
  const { note } = params;
  const { note: notes, attachment, activity } = notebooksService;
  const reader = { userId: params.userId, bypassAccess: params.bypassAccess };
  /** A part that fails leaves the note open and says so in its own place. */
  const failed = (part: string) => (error: unknown) => {
    log.error("A part under the title failed", { requestId: params.requestId, part, error });
    return null;
  };
  const read = readNoteText(note.contentMd);
  const linkedIds = extractNoteLinks(read.shown);
  const fileIds = attachment.extractIds(read.shown);
  const [files, backlinks, outgoing, noteAuthors, latest, versions, before] = await Promise.all([
    fileIds.length > 0 ? attachment.listByShortIds({ shortIds: fileIds, notebookId: note.notebookId }) : [],
    notes.backlinks.list({ noteId: note.id, ...reader, limit: NOTE_LINKS_PAGE }),
    notes.outgoingLinks.list({ noteId: note.id, shortIds: linkedIds, ...reader, limit: NOTE_LINKS_PAGE }),
    activity.noteAuthors({ noteId: note.id }).catch(failed("authors")),
    activity.list({ notebookId: note.notebookId, noteId: note.id, ...reader, limit: NOTE_ACTIVITY_PAGE }).catch(failed("activity")),
    params.canWrite
      ? notes.versions.list({ noteId: note.id, pagination: { page: 1, perPage: NOTE_VERSIONS_SHOWN, offset: 0 } }).catch(failed("versions"))
      : null,
    notes.versions
      .latestBefore({ noteId: note.id, before: new Date(Date.now() - CHANGED_SINCE_MS) })
      .then((version) => version && extractOutline(version.contentMd).map(({ id, digest }) => ({ id, digest })))
      .catch((error: unknown) => {
        failed("yesterday")(error);
        return "failed" as const;
      }),
  ]);
  const headings = extractHeadingLines(note.contentMd);
  const tasks = extractTasks(note.contentMd, read);
  const anchors = new Map(params.anchors?.map(({ id, line }) => [line, id]));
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
      if (!params.anchors) return item;
      const anchor = anchors.get(headings[index]!.line);
      // A heading Book does not draw, such as one inside a block, cannot be opened there.
      return anchor === undefined ? [] : { ...item, anchor };
    }),
    ownContents: hasOwnContents(note.contentMd),
    tasks,
    words: countWords(note.contentMd),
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
