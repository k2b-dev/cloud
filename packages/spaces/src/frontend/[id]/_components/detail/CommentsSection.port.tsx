import { cloudAvatarSource } from "@k2b/cloud/account/ui";
import { type DateContext, dates } from "@k2b/stdlib";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { announce, MarkdownEditor } from "@k2b/ui";
import { Avatar, Button, confirm, Dialog, Failed, Field, Input, Loading, Menu, Notice, Prose, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, For, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { SpaceComment } from "@/contracts";
import { createRetryToasts } from "../../../lib/feedback";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";

type Props = {
  spaceId: string;
  itemId: string;
  recurrenceId: string | null;
  comments: SpaceComment[];
  total: number;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  refreshing: boolean;
  loadingRows: number;
  loaded: boolean;
  loadError?: string;
  onLoadMore: () => void | Promise<void>;
  onRetry: () => void | Promise<void>;
  currentUserId: string;
  onUpdate: () => void;
  dateConfig?: DateContext;
  canWrite: boolean;
};

export default function CommentsSection(props: Props) {
  const t = useSpaceMessages();
  const toast = useToast();
  const retryToast = createRetryToasts();
  const createCommentMutation = mutations.create({
    mutation: async (content: string) => {
      const res = await apiClient[":id"].items[":itemId"].comments.$post({
        param: { id: props.spaceId, itemId: props.itemId },
        query: props.recurrenceId ? { recurrence_id: props.recurrenceId } : {},
        json: { content },
      });
      if (!res.ok) {
        throw new Error(await readResponseError(res, t.addCommentFailed));
      }
      return res.json();
    },
    // The new comment appears in the list, and a screen reader is told because focus stays in the composer. A failure
    // stays under the composer, which keeps the draft.
    onSuccess: () => {
      announce(t.commentAdded);
      props.onUpdate();
    },
  });

  const deleteCommentMutation = mutations.create<void, string>({
    mutation: async (id: string) => {
      const res = await apiClient[":id"].items[":itemId"].comments[":commentId"].$delete({
        param: { id: props.spaceId, itemId: props.itemId, commentId: id },
      });
      if (!res.ok) {
        throw new Error(await readResponseError(res, t.deleteCommentFailed));
      }
      await res.json();
    },
    // The comment leaves the list together with the control that had focus, so a screen reader is told.
    onSuccess: () => {
      announce(t.commentDeleted);
      props.onUpdate();
    },
    onError: (err) => toast(err.message, { status: "bad" }),
  });
  type CommentEdit = { itemId: string; id: string; content: string };
  const updateCommentMutation = mutations.create<void, CommentEdit, { edit: CommentEdit }>({
    onBefore: (edit) => ({ edit }),
    mutation: async ({ itemId, id, content }) => {
      const res = await apiClient[":id"].items[":itemId"].comments[":commentId"].$patch({
        param: { id: props.spaceId, itemId, commentId: id },
        json: { content },
      });
      if (!res.ok) throw new Error(await readResponseError(res, t.updateCommentFailed));
      await res.json();
    },
    onSuccess: () => {
      announce(t.commentUpdated);
      props.onUpdate();
    },
    // The edit dialog has closed, so Retry saves the captured text again instead of losing it, and stays until closed.
    onError: (err, context) =>
      retryToast(err.message, t.retry, () => context && updateCommentMutation.mutate(context.edit), { untilClosed: true }),
  });
  const [draft, setDraft] = createSignal("");
  const [editing, setEditing] = createSignal<SpaceComment | null>(null);
  const [edited, setEdited] = createSignal("");
  const post = async () => {
    const content = draft().trim();
    if (!content || createCommentMutation.loading()) return;
    // A failure keeps the draft and says so below the field.
    const outcome = await createCommentMutation.mutate(content);
    if (outcome === "success") setDraft("");
  };
  const saveEdit = async () => {
    const comment = editing();
    const content = edited().trim();
    if (!comment || !content) return;
    setEditing(null);
    await updateCommentMutation.mutate({ itemId: props.itemId, id: comment.id, content });
  };
  const deleteComment = async (id: string) => {
    if (deleteCommentMutation.loading()) return;
    if (await confirm({ title: t.deleteComment, description: t.deleteCommentQuestion, confirm: t.delete }))
      void deleteCommentMutation.mutate(id);
  };
  const sortedComments = () => [...props.comments].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());
  const readFailed = createMemo<boolean>(
    (failed) => Boolean(props.loadError) || ((props.refreshing || props.loadingMore) && failed),
    false,
  );

  // Ported from the approved mockup v6 (frame "task", styles in item.port.css): the section's head counts the comments and
  // loads earlier ones; each comment its face, its writer, its time and its words; the composer with its foot (the hint
  // and "Post comment"), in the open item's Canvas.
  return (
    <section class="it-sec" data-port="" aria-label={props.recurrenceId ? t.occurrenceComments : t.comments}>
      <h3 class="it-sh">
        {props.recurrenceId ? t.occurrenceComments : t.comments}
        <em>{props.total}</em>
        <Show when={props.hasMore}>
          <span class="it-sh-act">
            <Button variant="text" icon="chevron-up" disabled={props.loadingMore} onClick={() => void props.onLoadMore()}>
              {t.loadEarlierComments}
            </Button>
          </span>
        </Show>
      </h3>
      <Show when={props.loaded && readFailed()}>
        <div style={{ "margin-inline": "calc(-1 * var(--k2-edge))" }}>
          <Notice inset tone="bad" actions={[{ label: t.retry, icon: "refresh", onClick: () => void props.onRetry() }]}>
            {t.commentsRefreshFailed}
          </Notice>
        </div>
      </Show>
      <Show when={!props.loaded && !props.loading && props.loadError}>
        {(error) => <Failed text={error()} onRetry={() => void props.onRetry()} />}
      </Show>
      <Show when={props.loadingMore}>
        <Loading rows={Math.max(1, props.loadingRows)} lines={2} lead="avatar" />
      </Show>
      <Show when={!(props.loading && sortedComments().length === 0)} fallback={<Loading rows={2} lines={2} />}>
        <For each={sortedComments()}>
          {(comment) => (
            <div class="it-cmt">
              <Avatar
                name={comment.userName ?? t.unknownUser}
                image={comment.userId && comment.userAvatarHash ? cloudAvatarSource(comment.userId, comment.userAvatarHash) : undefined}
                decorative
              />
              <div>
                <div class="it-who">
                  <b>{comment.userName ?? t.unknownUser}</b>
                  <small>{dates.formatDateTimeRelative(comment.createdAt, props.dateConfig)}</small>
                  <Show when={props.canWrite && (comment.canEdit || comment.canDelete)}>
                    <span class="it-end">
                      <Menu
                        label={t.moreActionsFor({ label: comment.userName ?? t.unknownUser })}
                        items={[
                          ...(comment.canEdit
                            ? [
                                {
                                  label: t.editComment,
                                  icon: "pencil",
                                  onClick: () => {
                                    setEdited(comment.content);
                                    setEditing(comment);
                                  },
                                },
                              ]
                            : []),
                          ...(comment.canDelete
                            ? [{ label: t.deleteComment, icon: "trash", danger: true, onClick: () => void deleteComment(comment.id) }]
                            : []),
                        ]}
                      />
                    </span>
                  </Show>
                </div>
                <Prose markdown={comment.content} />
              </div>
            </div>
          )}
        </For>
      </Show>
      <Show when={props.canWrite}>
        {/* main's composer: the Markdown editor of @k2b/ui, as v1's Discussion.Composer embedded it. Ctrl or Cmd with Enter
            sends, Enter starts a new line or the next list entry, and the formatting keys format. */}
        <div class="it-composer">
          <MarkdownEditor
            aria-label={t.addComment}
            value={draft}
            onValueChange={setDraft}
            placeholder={t.commentPlaceholder}
            lines={4}
            noToolbar
            showStats={false}
            font="sans"
            disabled={createCommentMutation.loading()}
            error={createCommentMutation.error()?.message}
            onSubmit={() => void post()}
          />
          <div class="it-cf">
            <Button busy={createCommentMutation.loading()} disabled={!draft().trim()} onClick={() => void post()}>
              {t.postComment}
            </Button>
          </div>
        </div>
      </Show>
      <Show when={editing()}>
        <Dialog
          title={t.editComment}
          open
          onOpenChange={(open) => !open && setEditing(null)}
          foot={
            <>
              <Button onClick={() => setEditing(null)}>{t.cancel}</Button>
              <Button variant="primary" disabled={!edited().trim()} onClick={() => void saveEdit()}>
                {t.saveComment}
              </Button>
            </>
          }
        >
          <Field label={t.comment} name="comment-edit" required>
            <Input multiline value={edited()} onInput={setEdited} />
          </Field>
        </Dialog>
      </Show>
    </section>
  );
}
