import { logger } from "@k2b/cloud/services";
import type { NoteAuthors, NotebookActivityActor } from "../lib/activity-actions";
import {
  countWords,
  extractHeadingLines,
  extractOutline,
  hasOwnContents,
  isTitled,
  type OutlineItem,
  outlineSections,
} from "../lib/note-insights";
import { notebooksService } from "./index";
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

/** Versions the panel of the last change shows; the rest are in the version history. */
const NOTE_VERSIONS_SHOWN = 3;
/** "Changed since yesterday" compares with the newest version older than this. */
const CHANGED_SINCE_MS = 24 * 60 * 60 * 1000;

/** What stands under a note's title: its last change with the lists of its panel, and its contents. */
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
  words: number;
  /** The newest versions, for those who may write; the server opens versions for no one else. */
  versions: { items: Pick<NoteVersion, "id" | "createdAt" | "contributors">[]; total: number } | null;
  /** Each section of the newest version older than a day; null without one, "failed" when it could not be read. */
  yesterday: { id: string; digest: string }[] | null | "failed";
};

/** Reads what stands under the title of a note the caller has checked the reader may open. */
export const loadNoteHead = async (params: {
  requestId: string;
  note: Note;
  /** The reader may write in this notebook, also where the note is locked. */
  canWrite: boolean;
  userId: string;
  bypassAccess: boolean;
  /** The places of the headings in Book's page, by their source line. */
  anchors?: readonly { id: string; line?: number }[];
}): Promise<NoteHeadData> => {
  const { note } = params;
  const { note: notes, activity } = notebooksService;
  /** A part that fails leaves the note open and says so in its own place. */
  const failed = (part: string) => (error: unknown) => {
    log.error("A part under the title failed", { requestId: params.requestId, part, error });
    return null;
  };
  const [noteAuthors, latest, versions, before] = await Promise.all([
    activity.noteAuthors({ noteId: note.id }).catch(failed("authors")),
    activity
      .list({
        notebookId: note.notebookId,
        noteId: note.id,
        userId: params.userId,
        bypassAccess: params.bypassAccess,
        limit: NOTE_ACTIVITY_PAGE,
      })
      .catch(failed("activity")),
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
    tocItems: outlineSections(note.contentMd, headings).flatMap((item, index) => {
      if (!params.anchors) return item;
      const anchor = anchors.get(headings[index]!.line);
      // A heading Book does not draw, such as one inside a block, cannot be opened there.
      return anchor === undefined ? [] : { ...item, anchor };
    }),
    titled: isTitled(note.contentMd),
    ownContents: hasOwnContents(note.contentMd),
    words: countWords(note.contentMd),
    versions: versions && {
      items: versions.versions.map(({ id, createdAt, contributors }) => ({ id, createdAt, contributors })),
      total: versions.total,
    },
    yesterday: before,
  };
};
