import { extractNamedBlockSummaries, type NamedBlockSummary } from "@k2b/editor/markdown/lib/named-blocks";
import { noteTags } from "@k2b/editor/markdown/lib/note-tags";
import type { EarlyBlocks } from "../frontend/[id]/_components/editor/NoteEditor";
import type { AnnotationProjection } from "../lib/annotation-contracts";
import type { NoteCover, NoteLook } from "../lib/note-appearance";
import { type PresentationMode, resolvePresentationMode } from "../lib/presentation-mode";
import { requestedPresentationMode, withPresentationMode } from "../lib/presentation-url";
import { hasOnlySidebarFilterQuery, parseSidebarFilter, withSidebarFilter } from "../lib/sidebar-filter";
import { notebooksService } from "./index";
import { loadNoteHead, type NoteHeadData } from "./note-head";
import type { Note } from "./notes";

/** What the note's first screen shows beside its text, so the next note stands complete at once. */
export type NoteFirstView = {
  /** Its drawn blocks and the sizes of its images; null where the reader asked for none. */
  early: EarlyBlocks | null;
  /** Its comments; their text is left out where it is the note's. */
  annotations: (Omit<AnnotationProjection, "text"> & { text?: string }) | null;
};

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
  readonlyMode: boolean;
  namedBlocks: NamedBlockSummary[];
  tags: string[];
  head: NoteHeadData;
};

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
    noteId: string;
    noteTitle: string;
    contentMd: string | null;
    createdAt: string;
    updatedAt: string;
    lockedAt: string | null;
    historyIncomplete: boolean;
    isLocked: boolean;
    tags: string[];
    namedBlocks: NamedBlockSummary[];
    head: NoteHeadData;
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

  return {
    note: await toSelectedNote(note),
    readonlyMode: !params.canWrite || !!note.lockedAt,
    namedBlocks: extractNamedBlockSummaries(note.contentMd),
    tags: noteTags(note.contentMd),
    head: await loadNoteHead({ ...params, note }),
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
        noteId: state.note.id,
        noteTitle: state.note.title,
        contentMd: state.note.contentMd,
        createdAt: state.note.createdAt,
        updatedAt: state.note.updatedAt,
        lockedAt: state.note.lockedAt,
        historyIncomplete: state.note.historyIncomplete,
        isLocked: false,
        tags: state.tags,
        namedBlocks: state.namedBlocks,
        head: state.head,
        look: { icon: state.note.icon ?? null, cover: state.note.cover ?? null },
      },
      firstView,
    },
  };
};
