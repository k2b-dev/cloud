import { query } from "@k2b/stdlib/solid";
import { type Accessor, createMemo, createSignal } from "solid-js";
import { apiClient } from "@/api/client";
import type { Annotation, AnnotationProjection } from "../../../../lib/annotation-contracts";
import { editorAnnotations } from "../editor/note-preview";
import { WORKSPACE_EVENT, type WorkspaceEventDetail } from "../sidebar/workspace-events";

/**
 * The comments of one note for its margin: one projection from the server (comments, their places in one text, and
 * that text), reloaded after every change. Notebooks owns the comments; this store holds no second copy beyond the
 * pending writes it shows at once.
 */

/** Pages the margin reads at most: 20 pages of 30 comments. A note with more shows the first 600. */
const MAX_PAGES = 20;

export class CommentRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly details: Record<string, unknown> | undefined,
  ) {
    super(message);
  }
}

/** What the typed client returns: enough of a Response for these calls. */
type Reply = { ok: boolean; status: number; json(): Promise<unknown> };

const failure = async (response: Reply, fallback: string) => {
  let message = fallback;
  let details: Record<string, unknown> | undefined;
  try {
    const body = (await response.json()) as { message?: unknown; details?: unknown };
    if (typeof body.message === "string" && body.message) message = body.message;
    if (body.details && typeof body.details === "object") details = body.details as Record<string, unknown>;
  } catch {
    // The status and fallback message remain.
  }
  return new CommentRequestError(message, response.status, details);
};

/** One save as the server receives it. Its key names exactly this content: other content needs another key. */
export type CommentRequest = {
  quote: string;
  prefix: string;
  suffix: string;
  offsetHint: number;
  body: string;
  suggestion: string | null;
  idempotencyKey: string;
};

export type CommentDraft = {
  /** Tells this draft from the next one. */
  id: string;
  from: number;
  to: number;
  quote: string;
  prefix: string;
  suffix: string;
  body: string;
  suggestion: string | null;
  /** The save that may have arrived although no answer came: a retry sends it again before anything else. */
  sent: CommentRequest | null;
  saving: boolean;
  failed: boolean;
};

export type CommentsStore = ReturnType<typeof createCommentsStore>;

export const createCommentsStore = (options: {
  notebookId: string;
  noteId: string;
  initial?: AnnotationProjection | null;
  enabled: Accessor<boolean>;
  /** The editor beside the comments shows the note for reading. */
  readOnly: boolean;
  failedMessage: Accessor<string>;
}) => {
  const param = { noteId: options.noteId };
  const route = () => apiClient.notes[":noteId"].annotations;
  const comments = query.create({
    source: () => `${options.notebookId}/${options.noteId}`,
    enabled: options.enabled,
    ...(options.initial ? { initial: { source: `${options.notebookId}/${options.noteId}`, data: options.initial } } : {}),
    load: async (_source, { abortSignal }): Promise<AnnotationProjection> => {
      let projection: AnnotationProjection | undefined;
      let cursor: string | undefined;
      for (let page = 0; page < MAX_PAGES; page++) {
        const response = await route().$get({ param, query: cursor ? { cursor } : {} }, { init: { signal: abortSignal } });
        const shown = comments.data();
        // The note is gone: the editor says so, and its comments stay as they were.
        if (response.status === 404 && shown) return shown;
        if (!response.ok) throw await failure(response, options.failedMessage());
        const next = (await response.json()) as AnnotationProjection;
        // Every page answers for the same text; a page from a newer text starts over with it.
        projection =
          projection && projection.contentHash === next.contentHash ? { ...next, items: [...projection.items, ...next.items] } : next;
        if (!next.nextCursor) break;
        cursor = next.nextCursor;
      }
      return projection!;
    },
    subscribe: ({ invalidate }) => {
      const handle = (raw: Event) => {
        const detail = (raw as CustomEvent<WorkspaceEventDetail>).detail;
        const { event } = detail;
        if (event.notebookId !== options.notebookId) return;
        // A change of the note's text moves passages too; the editor maps them until the projection arrives.
        if ((event.type === "note.comments.changed" && event.noteId === options.noteId) || event.type === "workspace.invalidated")
          detail.cover(invalidate());
      };
      window.addEventListener(WORKSPACE_EVENT, handle);
      return () => window.removeEventListener(WORKSPACE_EVENT, handle);
    },
  });

  /** Comment ids hidden at once while their deletion or resolution is on its way. */
  const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
  const hide = (id: string, on: boolean) =>
    setHidden((previous) => {
      const next = new Set(previous);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  // The server renders the first page; a note with more comments reads the rest at once.
  if (options.initial?.nextCursor) queueMicrotask(() => void comments.refresh().catch(() => undefined));

  const projection = createMemo(() => {
    const read = comments.data();
    return read && editorAnnotations(read, options.readOnly);
  });
  const items = createMemo<Annotation[]>(() => (projection()?.items ?? []).filter((item) => !hidden().has(item.id)));
  const reload = () => comments.invalidate();

  const call = async <T>(request: Promise<Reply>): Promise<T> => {
    const response = await request;
    if (!response.ok) throw await failure(response, options.failedMessage());
    return (await response.json()) as T;
  };
  const one = () => route()[":annotationId"];
  const annotationParam = (id: string) => ({ param: { ...param, annotationId: id } });

  return {
    projection,
    items,
    error: comments.error,
    loading: comments.loading,
    refresh: comments.refresh,
    reload,
    hide,
    create: (request: CommentRequest) => call<Annotation>(route().$post({ param, json: request })),
    /** Replies after the ones a comment arrives with. */
    replies: (id: string, cursor: string) =>
      call<{ items: Annotation["replies"]; nextCursor: string | null }>(one().replies.$get({ ...annotationParam(id), query: { cursor } })),
    reply: (id: string, body: string, idempotencyKey: string) =>
      call<unknown>(one().replies.$post({ ...annotationParam(id), json: { body, idempotencyKey } })),
    edit: (id: string, body: string, suggestion?: string | null) =>
      call<unknown>(one().$patch({ ...annotationParam(id), json: suggestion === undefined ? { body } : { body, suggestion } })),
    remove: (id: string) => call<unknown>(one().$delete(annotationParam(id))),
    restore: (id: string) => call<unknown>(one().restore.$post(annotationParam(id))),
    resolve: (id: string, resolved: boolean) => call<unknown>(one().resolve.$post({ ...annotationParam(id), json: { resolved } })),
    /** Accepts the thread's own suggestion, or the one a reply carries. */
    accept: (id: string, operationId: string, expectedText?: string, replyId?: string) =>
      call<{ operationId: string }>(
        one().accept.$post({
          ...annotationParam(id),
          json: { operationId, ...(expectedText === undefined ? {} : { expectedText }), ...(replyId ? { replyId } : {}) },
        }),
      ),
    reject: (id: string, rejected: boolean, replyId?: string) =>
      call<unknown>(one().reject.$post({ ...annotationParam(id), json: { rejected, ...(replyId ? { replyId } : {}) } })),
    undoAccept: (id: string, operationId: string) =>
      call<unknown>(one()["undo-accept"].$post({ ...annotationParam(id), json: { operationId } })),
  };
};
