import { cloudAvatarSource } from "@k2b/cloud/account/ui";
import { MarkdownField } from "@k2b/editor/field";
import { type DateContext, dates } from "@k2b/stdlib";
import { mutation as mutations } from "@k2b/stdlib/solid";
import { announce } from "@k2b/ui";
import { Avatar, Button, confirm, Failed, Field, Loading, Menu, Notice, Prose, useToast } from "@k2b/ui/v2";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import { apiClient } from "@/api/client";
import type { SpaceComment } from "@/contracts";
import { readResponseError } from "../../../lib/response";
import { useSpaceMessages } from "../../messages";
import MarkdownEdit from "./MarkdownEdit.port";

type Props = {
  /** Unsent comments by item and occurrence; they live as long as the page. */
  drafts?: Map<string, string>;
  spaceId: string;
  itemId: string;
  /** The item's name, for a comment that fails after the person went on to another item. */
  itemTitle: string;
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
  let closed = false;
  onCleanup(() => {
    closed = true;
  });
  const createCommentMutation = mutations.create<unknown, string, { title: string }>({
    onBefore: () => ({ title: props.itemTitle }),
    mutation: async (content) => {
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
    // stays under the composer, which keeps the draft; when another item is open by then, a toast names this one.
    onSuccess: () => {
      announce(t.commentAdded);
      props.onUpdate();
    },
    onError: (error, context) => {
      if (closed) toast(t.commentNotSent({ title: context?.title ?? "", message: error.message }), { status: "bad", keep: true });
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
  const [editError, setEditError] = createSignal<string>();
  const updateCommentMutation = mutations.create<void, CommentEdit>({
    mutation: async ({ itemId, id, content }) => {
      const res = await apiClient[":id"].items[":itemId"].comments[":commentId"].$patch({
        param: { id: props.spaceId, itemId, commentId: id },
        json: { content },
      });
      if (!res.ok) throw new Error(await readResponseError(res, t.updateCommentFailed));
      await res.json();
    },
    onError: (err) => setEditError(err.message),
    onSuccess: () => {
      announce(t.commentUpdated);
      props.onUpdate();
    },
  });
  const key = JSON.stringify([props.itemId, props.recurrenceId]);
  const drafts = props.drafts;
  const [draft, setText] = createSignal(drafts?.get(key) ?? "");
  const setDraft = (value: string) => {
    setText(value);
    if (value) drafts?.set(key, value);
    else drafts?.delete(key);
  };
  const [editing, setEditing] = createSignal<SpaceComment | null>(null);
  const [edited, setEdited] = createSignal("");
  const post = async () => {
    const content = draft().trim();
    if (!content || createCommentMutation.loading()) return;
    // A failure keeps the draft and says so below the field.
    const outcome = await createCommentMutation.mutate(content);
    if (outcome === "success" && (!drafts || drafts.get(key)?.trim() === content)) setDraft("");
  };
  const saveEdit = async () => {
    const comment = editing();
    const content = edited().trim();
    if (!comment || !content || updateCommentMutation.loading()) return;
    if ((await updateCommentMutation.mutate({ itemId: props.itemId, id: comment.id, content })) === "success") setEditing(null);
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

  return (
    <section class="it-sec" data-port="" aria-label={props.recurrenceId ? t.occurrenceComments : t.comments}>
      <Show when={props.total > 0 || props.hasMore}>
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
      </Show>
      <Show when={props.loaded && readFailed()}>
        <Notice tone="bad" actions={[{ label: t.retry, icon: "refresh", onClick: () => void props.onRetry() }]}>
          {t.commentsRefreshFailed}
        </Notice>
      </Show>
      <Show when={!props.loaded && !props.loading && props.loadError}>
        {(error) => <Failed quiet text={error()} onRetry={() => void props.onRetry()} />}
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
                                    setEditError(undefined);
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
                <Show when={editing()?.id === comment.id} fallback={<Prose markdown={comment.content} />}>
                  <MarkdownEdit
                    label={t.editComment}
                    value={edited()}
                    original={comment.content}
                    rows={3}
                    required
                    save={t.saveComment}
                    busy={updateCommentMutation.loading()}
                    error={editError()}
                    onChange={setEdited}
                    onSave={() => void saveEdit()}
                    onCancel={() => setEditing(null)}
                  />
                </Show>
              </div>
            </div>
          )}
        </For>
      </Show>
      <Show when={props.canWrite}>
        {/* The comment is written in the Markdown field of @k2b/editor: it reads as the comment will, and loads the editor with
            the first edit. Ctrl or Cmd with Enter sends, Enter starts a new line, and the formatting keys format. A failed
            send keeps the draft and says so under the field. */}
        <div class="it-composer">
          <Field error={createCommentMutation.error()?.message}>
            <MarkdownField
              label={t.addComment}
              value={draft()}
              onChange={setDraft}
              placeholder={t.commentPlaceholder}
              rows={2}
              actions={() => (
                <span class="it-send">
                  <Button
                    variant="primary"
                    icon="arrow-up"
                    label={t.postComment}
                    busy={createCommentMutation.loading()}
                    disabled={!draft().trim()}
                    onClick={() => void post()}
                  />
                </span>
              )}
              disabled={createCommentMutation.loading()}
              onSubmit={() => void post()}
            />
          </Field>
        </div>
      </Show>
    </section>
  );
}
