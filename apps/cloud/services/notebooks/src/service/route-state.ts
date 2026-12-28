import { logger } from "@k2b/cloud/services";
import { extractNamedBlockSummaries, type NamedBlockSummary } from "@k2b/editor/markdown/lib/named-blocks";
import type { EarlyBlocks } from "../frontend/[id]/_components/editor/NoteEditor";
import type { NoteAuthors, NotebookActivityActor } from "../lib/activity-actions";
import type { AnnotationProjection } from "../lib/annotation-contracts";
import type { NoteCover, NoteLook } from "../lib/note-appearance";
import { extractOutline, extractTaskProgress, type OutlineItem, type TaskProgress } from "../lib/note-insights";
import { type PresentationMode, resolvePresentationMode } from "../lib/presentation-mode";
import { requestedPresentationMode, withPresentationMode } from "../lib/presentation-url";
import { hasOnlySidebarFilterQuery, parseSidebarFilter, withSidebarFilter } from "../lib/sidebar-filter";
import type { Attachment } from "./attachments";
import { notebooksService } from "./index";
import type { Backlink } from "./links";
import type { Note } from "./notes";
import { extractTags } from "./tags";

const log = logger("notebooks:route-state");

/** What the note's first screen shows beside its text, so the next note stands complete at once. */
export type NoteFirstView = {
  /** Its drawn blocks and the sizes of its images; null where the reader asked for none. */
  early: EarlyBlocks | null;
  /** Its comments; their text is left out where it is the note's. */
  annotations: (Omit<AnnotationProjection, "text"> & { text?: string }) | null;
};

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

type PublicAttachment = Omit<Attachment, "shortId">;

export type SelectedNoteRouteState = {
  note: {
    id: string;
    title: string;
    historyIncomplete: boolean;
    contentMd: string | null;
    lockedAt: string | null;
    parentId: string | null;
    createdAt: string;
    updatedAt: string;
    createdBy: string | null;
    /** The note's symbol and cover (lib/note-appearance.ts). */
    icon?: string | null;
    cover?: NoteCover | null;
  };
  noteAuthors: NoteAuthors;
  initialActivity?: NoteActivitySnapshot | null;
  readonlyMode: boolean;
  tocItems: OutlineItem[];
  taskProgress: TaskProgress;
  namedBlocks: NamedBlockSummary[];
  /** The first page of the notes that link here (`NOTE_LINKS_PAGE`); `backlinksTotal` counts them all. */
  backlinks: Backlink[];
  backlinksTotal: number;
  relations: NoteDetailRelations;
  panelAttachments: PublicAttachment[];
};

/** What a note links to and its tags, for the detail panel. */
export type NoteDetailRelations = {
  outgoing: Backlink[];
  tags: string[];
};

/**
 * Links the panel lists for a note in each direction: the most one page of the API returns (`PaginationQuerySchema`'s
 * `per_page` maximum). The panel loads further backlinks page by page.
 */
export const NOTE_LINKS_PAGE = 100;

export type EditableNoteRouteData = {
  href: string;
  note: {
    id: string;
    title: string;
    historyIncomplete: boolean;
    contentMd: string | null;
    createdAt: string;
    updatedAt: string;
    lockedAt: string | null;
    parentId: string | null;
  };
  detail: {
    noteAuthors: NoteAuthors;
    initialActivity?: NoteActivitySnapshot | null;
    noteId: string;
    noteTitle: string;
    contentMd: string | null;
    createdAt: string;
    updatedAt: string;
    lockedAt: string | null;
    historyIncomplete: boolean;
    isLocked: boolean;
    tocItems: OutlineItem[];
    taskProgress: TaskProgress;
    attachments: PublicAttachment[];
    backlinks: Backlink[];
    backlinksTotal: number;
    relations: NoteDetailRelations;
    namedBlocks: NamedBlockSummary[];
    /** The note's symbol and cover, for the look above its title and the details head. */
    look: NoteLook;
  };
  firstView: NoteFirstView;
};

export type NotebookRouteStateResponse =
  | { kind: "ok"; state: EditableNoteRouteData }
  | { kind: "fallback"; reason: "invalid-target" | "not-found" | "readonly" };

type LoadSelectedNoteParams = {
  requestId: string;
  notebookId: string;
  notebookShortId: string;
  noteId: string;
  canWrite: boolean;
  userId: string;
  bypassAccess: boolean;
  /** The note when the caller has read it already (the page loader), so it is read once per request. */
  note?: Note | null;
};

const toSelectedNote = async (note: Note): Promise<SelectedNoteRouteState["note"]> => ({
  id: note.shortId,
  title: note.title,
  historyIncomplete: note.historyIncomplete,
  contentMd: note.contentMd,
  lockedAt: note.lockedAt,
  parentId: note.parentId
    ? ((await notebooksService.note.resolveIdsToShortIds({ ids: [note.parentId] })).get(note.parentId) ?? null)
    : null,
  createdAt: note.createdAt,
  updatedAt: note.updatedAt,
  createdBy: note.createdBy,
  icon: note.icon ?? null,
  cover: note.cover ?? null,
});

export const loadSelectedNoteRouteState = async (params: LoadSelectedNoteParams): Promise<SelectedNoteRouteState | null> => {
  // The saved Markdown is all a note needs to open; its Yjs state loads only when someone edits it.
  const note = params.note !== undefined ? params.note : await notebooksService.note.getByShortId({ shortId: params.noteId });
  if (!note || note.notebookId !== params.notebookId) return null;

  const readonlyMode = !params.canWrite || !!note.lockedAt;
  const tocItems = extractOutline(note.contentMd);
  const taskProgress = extractTaskProgress(note.contentMd);
  const namedBlocks = extractNamedBlockSummaries(note.contentMd);

  const attachmentShortIds = notebooksService.attachment.extractIds(note.contentMd);
  const [referencedAttachments, backlinks, outgoing, noteAuthors, activity] = await Promise.all([
    attachmentShortIds.length > 0
      ? notebooksService.attachment.listByShortIds({ shortIds: attachmentShortIds, notebookId: params.notebookId })
      : Promise.resolve([]),
    notebooksService.note.backlinks.list({
      noteId: note.id,
      userId: params.userId,
      bypassAccess: params.bypassAccess,
      limit: NOTE_LINKS_PAGE,
    }),
    notebooksService.note.outgoingLinks.list({
      noteId: note.id,
      userId: params.userId,
      bypassAccess: params.bypassAccess,
      limit: NOTE_LINKS_PAGE,
    }),
    notebooksService.activity.noteAuthors({ noteId: note.id }),
    notebooksService.activity
      .list({
        notebookId: params.notebookId,
        noteId: note.id,
        userId: params.userId,
        bypassAccess: params.bypassAccess,
        limit: NOTE_ACTIVITY_PAGE,
      })
      .catch((error: unknown) => {
        log.error("Activity snapshot failed", {
          requestId: params.requestId,
          error,
        });
        return null;
      }),
  ]);

  return {
    note: await toSelectedNote(note),
    readonlyMode,
    noteAuthors,
    initialActivity: activity
      ? {
          data: activity.items.map(({ id, actor, action, metadata, occurrenceCount, lastOccurredAt }) => ({
            id,
            actor,
            action,
            metadata,
            occurrenceCount,
            lastOccurredAt,
          })),
          nextCursor: activity.nextCursor,
        }
      : null,
    tocItems,
    taskProgress,
    namedBlocks,
    backlinks: backlinks.items,
    backlinksTotal: backlinks.total,
    relations: {
      outgoing,
      tags: extractTags(note.contentMd),
    },
    panelAttachments: referencedAttachments.map((attachment) => ({
      id: attachment.shortId,
      notebookId: params.notebookShortId,
      filename: attachment.filename,
      mimeType: attachment.mimeType,
      sizeBytes: attachment.sizeBytes,
      kind: attachment.kind,
      createdBy: attachment.createdBy,
      createdAt: attachment.createdAt,
    })),
  };
};

type ResolveEditableRouteParams = Omit<LoadSelectedNoteParams, "noteId" | "note"> & {
  href: string;
  origin: string;
  defaultPresentationMode: PresentationMode;
  /** Reads the first view of a note that this person may write in. */
  readFirstView: (note: Note) => Promise<NoteFirstView>;
};

const parseSameNotebookNoteHref = (
  params: ResolveEditableRouteParams,
): { noteId: string; hrefQuery: ReturnType<typeof parseSidebarFilter>; requestedMode?: PresentationMode } | null => {
  try {
    const url = new URL(params.href, params.origin);
    const requestedMode = requestedPresentationMode(url.searchParams);
    const filterParams = new URLSearchParams(url.searchParams);
    if (requestedMode) filterParams.delete("mode");
    if (url.origin !== params.origin || url.hash || !hasOnlySidebarFilterQuery(filterParams)) return null;
    const match = url.pathname.match(/^\/app\/notebooks\/([^/]+)\/notes\/([^/]+)$/);
    if (!match || decodeURIComponent(match[1]!) !== params.notebookShortId) return null;
    const noteId = decodeURIComponent(match[2]!);
    if (!/^[A-Za-z0-9]{6}$/.test(noteId)) return null;
    return {
      noteId,
      hrefQuery: parseSidebarFilter(url.searchParams),
      requestedMode,
    };
  } catch {
    return null;
  }
};

export const loadEditableNoteRouteData = async (params: ResolveEditableRouteParams): Promise<NotebookRouteStateResponse> => {
  const target = parseSameNotebookNoteHref(params);
  if (!target) return { kind: "fallback", reason: "invalid-target" };

  // Only the existing Write workspace can apply this payload. Book and Read-only
  // fall back to a full server load instead of mounting into an editable owner.
  if (
    resolvePresentationMode({
      permission: params.canWrite ? "write" : "read",
      requestedMode: target.requestedMode,
      defaultPresentationMode: params.defaultPresentationMode,
      locked: false,
    }) !== "write"
  ) {
    return { kind: "fallback", reason: "readonly" };
  }

  const note = await notebooksService.note.getByShortId({ shortId: target.noteId });
  if (note?.notebookId !== params.notebookId) return { kind: "fallback", reason: "not-found" };
  if (note.lockedAt) return { kind: "fallback", reason: "readonly" };
  const [state, firstView] = await Promise.all([
    loadSelectedNoteRouteState({ ...params, noteId: target.noteId, note }),
    params.readFirstView(note),
  ]);
  if (!state) return { kind: "fallback", reason: "not-found" };

  const noteHref = withSidebarFilter(
    `/app/notebooks/${encodeURIComponent(params.notebookShortId)}/notes/${encodeURIComponent(state.note.id)}`,
    target.hrefQuery,
  );
  const href = target.requestedMode ? withPresentationMode(noteHref, target.requestedMode) : noteHref;
  return {
    kind: "ok",
    state: {
      href,
      note: {
        id: state.note.id,
        title: state.note.title,
        historyIncomplete: state.note.historyIncomplete,
        contentMd: state.note.contentMd,
        createdAt: state.note.createdAt,
        updatedAt: state.note.updatedAt,
        lockedAt: state.note.lockedAt,
        parentId: state.note.parentId,
      },
      detail: {
        noteAuthors: state.noteAuthors,
        initialActivity: state.initialActivity,
        noteId: state.note.id,
        noteTitle: state.note.title,
        contentMd: state.note.contentMd,
        createdAt: state.note.createdAt,
        updatedAt: state.note.updatedAt,
        lockedAt: state.note.lockedAt,
        historyIncomplete: state.note.historyIncomplete,
        isLocked: false,
        tocItems: state.tocItems,
        taskProgress: state.taskProgress,
        attachments: state.panelAttachments,
        backlinks: state.backlinks,
        backlinksTotal: state.backlinksTotal,
        relations: state.relations,
        namedBlocks: state.namedBlocks,
        look: { icon: state.note.icon ?? null, cover: state.note.cover ?? null },
      },
      firstView,
    },
  };
};
