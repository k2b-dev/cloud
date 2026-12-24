import { importOnDemand } from "@k2b/cloud/browser/reload";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { announce, toast, useLocale } from "@k2b/ui";
import { createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { apiClient } from "../../api/client";
import type { ConversationComment } from "../../service/collaboration";
import { readApiError } from "./api-response";
import { mailConversationUiMessages } from "./mail-conversation-ui-messages";
import { reconcileComments } from "./mail-details-reconciliation";
import { createRetryToasts } from "./mail-feedback";

/**
 * The internal notes of the open conversation, as the timeline shows them: the newest page from the page data,
 * live updates merged by revision, earlier pages on request, and editing or deleting one note.
 */
export function createMailConversationNotes(props: {
  mailboxId: () => string;
  conversationId: () => string | null;
  comments: () => readonly ConversationComment[];
  cursor: () => string | null;
}) {
  const locale = useLocale();
  const t = createMemo(() => mailConversationUiMessages.resolve([locale()]).t);
  const retryToast = createRetryToasts();
  // The workspace updates its notes in place. A copy keeps every revision as it was: a changed note is noticed, and a
  // note being edited still names the revision its text started from.
  const newest = createMemo(() => props.comments().map((comment) => ({ ...comment })));
  const [notes, setNotes] = createSignal<ConversationComment[]>(reconcileComments([], newest()));
  const [cursor, setCursor] = createSignal(props.cursor());
  const [loadingEarlier, setLoadingEarlier] = createSignal(false);
  const [earlierError, setEarlierError] = createSignal<string | null>(null);
  const pageOf = new Map<string, string>();
  let extended = false;
  let request = 0;
  let disposed = false;

  createEffect(
    on(
      props.conversationId,
      () => {
        request++;
        pageOf.clear();
        extended = false;
        setLoadingEarlier(false);
        setEarlierError(null);
        editNote.abort();
        removeNote.abort();
        setNotes(reconcileComments([], newest()));
        setCursor(props.cursor());
      },
      { defer: true },
    ),
  );
  // Live updates bring the newest page again; notes loaded before it and newer revisions stay.
  createEffect(
    on(
      newest,
      (incoming) => {
        const conversationId = props.conversationId();
        setNotes((current) =>
          reconcileComments(
            current.filter((note) => note.conversationId === conversationId),
            incoming.filter((note) => note.conversationId === conversationId),
          ),
        );
        if (!extended) setCursor(props.cursor());
      },
      { defer: true },
    ),
  );

  const loadEarlier = async (): Promise<void> => {
    const current = cursor();
    const conversationId = props.conversationId();
    if (!current || !conversationId || loadingEarlier()) return;
    const id = ++request;
    setLoadingEarlier(true);
    setEarlierError(null);
    try {
      const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].comments.$get({
        param: { mailboxId: props.mailboxId(), conversationId },
        query: { cursor: current, limit: "100", order: "newest", includeSummaries: "true" },
      });
      if (!response.ok) throw new Error(await readApiError(response, t().loadCommentsFailed));
      const page = await response.json();
      if (id !== request || disposed) return;
      for (const note of page.items) pageOf.set(note.id, current);
      extended = true;
      setNotes((existing) => reconcileComments(existing, page.items));
      setCursor(page.nextCursor);
    } catch (error) {
      if (id === request && !disposed) setEarlierError(error instanceof Error ? error.message : t().loadCommentsFailed);
    } finally {
      if (id === request) setLoadingEarlier(false);
    }
  };

  /** `shown` answers whether the editor that started the save still shows its text and its failure. */
  type NoteEdit = { mailboxId: string; conversationId: string; note: ConversationComment; body: string; shown?: () => boolean };
  const editNote = mutations.create<ConversationComment, NoteEdit, { edit: NoteEdit }>({
    onBefore: (edit) => ({ edit }),
    mutation: async ({ mailboxId, conversationId, note, body, shown }, { abortSignal }) => {
      const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].comments[":commentId"].$patch(
        { param: { mailboxId, conversationId, commentId: note.id }, json: { expectedRevision: note.revision, body } },
        { init: { signal: abortSignal } },
      );
      if (shown && response.status === 409) {
        // Re-read the same page, including a note opened from the older history.
        const latest = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].comments.$get(
          {
            param: { mailboxId, conversationId },
            query: { order: "newest", limit: "100", cursor: pageOf.get(note.id) },
          },
          { init: { signal: abortSignal } },
        );
        if (!latest.ok) throw new Error(await readApiError(latest, t().loadCommentsFailed));
        const page = await latest.json();
        if (!abortSignal.aborted && conversationId === props.conversationId())
          setNotes((current) => reconcileComments(current, page.items));
      }
      if (!response.ok) throw new Error(await readApiError(response, t().updateCommentFailed));
      return response.json();
    },
    onSuccess: (updated) => {
      setNotes((current) => reconcileComments(current, [updated]));
      announce(t().commentUpdated);
    },
    // An editor that is gone cannot say it, so Retry saves the captured text again instead of losing it.
    onError: (error, context) =>
      context?.edit.shown?.()
        ? undefined
        : retryToast(error.message, { retryLabel: t().retry, retry: () => context && editNote.mutate(context.edit) }),
  });

  const removeNote = mutations.create<ConversationComment | null, ConversationComment>({
    mutation: async (note, { abortSignal }) => {
      const conversationId = props.conversationId();
      // the question is v2's, loaded when asked, so the v1 workspace's eager code stays without it; a load that fails
      // says so with Reload and deletes nothing
      const asking = await importOnDemand(() => import("./mail-confirm"));
      if (!asking) return null;
      const confirmed = await asking.confirm({
        title: t().deleteCommentTitle,
        description: t().deletedAuditTrail,
        confirm: t().deleteComment,
        danger: true,
      });
      if (!confirmed || abortSignal.aborted || !conversationId || conversationId !== note.conversationId) return null;
      const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].comments[":commentId"].$delete(
        { param: { mailboxId: props.mailboxId(), conversationId, commentId: note.id }, json: { expectedRevision: note.revision } },
        { init: { signal: abortSignal } },
      );
      if (!response.ok) throw new Error(await readApiError(response, t().deleteCommentFailed));
      return note;
    },
    // The note stays at its place as a quiet "Note deleted" line, as everyone else sees it after the next update.
    onSuccess: (note) => {
      if (!note) return;
      const now = new Date().toISOString();
      setNotes((current) =>
        current.map((item) => (item.id === note.id ? { ...item, body: null, deletedAt: now, revision: item.revision + 1 } : item)),
      );
      announce(t().commentDeleted);
    },
    onError: (error) => toast.error(error.message),
  });

  /**
   * Writes a new internal note and shows it in the timeline at once. It throws the server's reason, so the caller keeps
   * the text and offers to save again; it never touches a draft.
   */
  const createNote = async (body: string, failed: string): Promise<ConversationComment> => {
    const conversationId = props.conversationId();
    if (!conversationId) throw new Error(failed);
    const response = await apiClient.mailboxes[":mailboxId"].conversations[":conversationId"].comments.$post({
      param: { mailboxId: props.mailboxId(), conversationId },
      json: { body },
    });
    if (!response.ok) throw new Error(await readApiError(response, failed));
    const created = await response.json();
    if (!disposed && props.conversationId() === created.conversationId) setNotes((current) => reconcileComments(current, [created]));
    return created;
  };

  onCleanup(() => {
    disposed = true;
    editNote.abort();
    removeNote.abort();
  });

  return {
    notes,
    hasEarlier: () => cursor() !== null,
    loadingEarlier,
    earlierError,
    loadEarlier,
    save: async (note: ConversationComment, body: string) => {
      const conversationId = props.conversationId();
      if (!conversationId) return;
      await editNote.mutate({ mailboxId: props.mailboxId(), conversationId, note, body });
    },
    /** Saves from an editor that keeps the text and names a failure itself, as long as `shown` says it is there. */
    saveInline: async (note: ConversationComment, body: string, shown: () => boolean) => {
      if (note.conversationId !== props.conversationId()) return false;
      return (
        (await editNote.mutate({ mailboxId: props.mailboxId(), conversationId: note.conversationId, note, body, shown })) === "success"
      );
    },
    editError: editNote.error,
    saving: () => editNote.loading(),
    remove: (note: ConversationComment) => void removeNote.mutate(note),
    create: createNote,
  };
}
