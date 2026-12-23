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
import MarkdownEdit, { returnFocus } from "./MarkdownEdit.port";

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

  const deleteCommentMutation = mutations.create<void, { itemId: string; id: string }>({
    mutation: async ({ itemId, id }) => {
      const res = await apiClient[":id"].items[":itemId"].comments[":commentId"].$delete({
        param: { id: props.spaceId, itemId, commentId: id },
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
  const drafts = props.drafts;
  /** A comment while someone edits it. Its text waits in `drafts`, as an unsent comment does. */
  type CommentEdit = { text: string; started: boolean; error?: string };
  const EDIT = "comment:";
  const waiting: Record<string, CommentEdit> = {};
  for (const [name, text] of drafts ?? []) if (name.startsWith(EDIT)) waiting[name.slice(EDIT.length)] = { text, started: false };
  const [edits, setEdits] = createSignal(waiting);
  /** A comment that is already being edited keeps what is typed. */
  const beginEdit = (id: string, text: string) => setEdits((current) => ({ [id]: { text, started: true }, ...current }));
  /** Changes a comment that is still being edited. */
  const changeEdit = (id: string, change: Partial<CommentEdit>) =>
    setEdits((current) => {
      const edit = current[id];
      return edit ? { ...current, [id]: { ...edit, ...change } } : current;
    });
  const endEdit = (id: string) => {
    drafts?.delete(EDIT + id);
    setEdits(({ [id]: _, ...rest }) => rest);
  };
  // Each comment saves on its own, so a second one can be edited while the first is on its way.
  type CommentSave = { itemId: string; title: string; content: string };
  const saves = mutations.keyed<string, void, CommentSave, CommentSave>((id) => ({
    onBefore: (intent) => {
      changeEdit(id, { error: undefined });
      return intent;
    },
    mutation: async ({ itemId, content }) => {
      const res = await apiClient[":id"].items[":itemId"].comments[":commentId"].$patch({
        param: { id: props.spaceId, itemId, commentId: id },
        json: { content },
      });
      if (!res.ok) throw new Error(await readResponseError(res, t.updateCommentFailed));
      await res.json();
    },
    // A failure stays under the text. When the item is no longer open, a toast names it; its text waits in the draft.
    onError: (error, intent) => {
      if (closed) toast(t.textNotSaved({ title: intent?.title ?? "", message: error.message }), { status: "bad", keep: true });
      else changeEdit(id, { error: error.message });
    },
    onSuccess: () => {
      endEdit(id);
      announce(t.commentUpdated);
      props.onUpdate();
    },
  }));
  const key = JSON.stringify([props.itemId, props.recurrenceId]);
  const [draft, setText] = createSignal(drafts?.get(key) ?? "");
  const setDraft = (value: string) => {
    setText(value);
    if (value) drafts?.set(key, value);
    else drafts?.delete(key);
  };
  const post = async () => {
    const content = draft().trim();
    if (!content || createCommentMutation.loading()) return;
    // A failure keeps the draft and says so below the field.
    const outcome = await createCommentMutation.mutate(content);
    if (outcome === "success" && (!drafts || drafts.get(key)?.trim() === content)) setDraft("");
  };
  const deleteComment = async (id: string) => {
    if (deleteCommentMutation.loading()) return;
    const itemId = props.itemId;
    if (await confirm({ title: t.deleteComment, description: t.deleteCommentQuestion, confirm: t.delete, danger: true }))
      void deleteCommentMutation.mutate({ itemId, id });
  };
  // Rows follow the comment, not its data: a live update keeps the editor in a row, its focus and what is typed.
  const ids = createMemo(
    () =>
      [...props.comments].sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()).map((comment) => comment.id),
    undefined,
    { equals: (left, right) => left.length === right.length && left.every((id, index) => id === right[index]) },
  );
  const commentOf = (id: string) => props.comments.find((comment) => comment.id === id);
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
      <Show when={!(props.loading && ids().length === 0)} fallback={<Loading rows={2} lines={2} />}>
        <For each={ids()}>
          {(id) => {
            const saving = saves(id);
            let row: HTMLDivElement | undefined;
            const leave = () => returnFocus(() => row, ".it-who button");
            const cancel = () => {
              endEdit(id);
              leave();
            };
            const save = async (comment: SpaceComment) => {
              const content = edits()[id]?.text.trim();
              if (!content) return;
              if (content === comment.content.trim()) return cancel();
              if ((await saving.mutate({ itemId: props.itemId, title: props.itemTitle, content })) === "success") leave();
            };
            return (
              <Show when={commentOf(id)}>
                {(comment) => (
                  <div ref={row} class="it-cmt">
                    <Avatar
                      name={comment().userName ?? t.unknownUser}
                      image={
                        comment().userId && comment().userAvatarHash
                          ? cloudAvatarSource(comment().userId!, comment().userAvatarHash!)
                          : undefined
                      }
                      decorative
                    />
                    <div>
                      <div class="it-who">
                        <b>{comment().userName ?? t.unknownUser}</b>
                        <small>{dates.formatDateTimeRelative(comment().createdAt, props.dateConfig)}</small>
                        <Show when={props.canWrite && (comment().canEdit || comment().canDelete)}>
                          <span class="it-end">
                            <Menu
                              label={t.moreActionsFor({ label: comment().userName ?? t.unknownUser })}
                              items={[
                                ...(comment().canEdit
                                  ? [
                                      {
                                        label: t.editComment,
                                        icon: "pencil",
                                        onClick: () => beginEdit(id, comment().content),
                                      },
                                    ]
                                  : []),
                                ...(comment().canDelete
                                  ? [{ label: t.deleteComment, icon: "trash", danger: true, onClick: () => void deleteComment(id) }]
                                  : []),
                              ]}
                            />
                          </span>
                        </Show>
                      </div>
                      <Show when={props.canWrite && comment().canEdit && edits()[id]} fallback={<Prose markdown={comment().content} />}>
                        {(edit) => (
                          <MarkdownEdit
                            started={edit().started}
                            label={t.editComment}
                            value={edit().text}
                            original={comment().content}
                            rows={3}
                            required
                            save={t.saveComment}
                            busy={saving.loading()}
                            error={edit().error}
                            onChange={(value) => {
                              if (!edits()[id]) return;
                              changeEdit(id, { text: value });
                              drafts?.set(EDIT + id, value);
                            }}
                            onSave={() => void save(comment())}
                            onCancel={cancel}
                          />
                        )}
                      </Show>
                    </div>
                  </div>
                )}
              </Show>
            );
          }}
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
