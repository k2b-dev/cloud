import { createMemo, For, Show } from "solid-js";
import { CommentCard } from "./CommentCard";
import { CommentComposer } from "./CommentComposer";
import { CommentsDialog, CommentsEmpty, CommentsFailed, CommentsLoading } from "./comment-controls";
import type { CommentsUi } from "./comments-ui";

/** A passage in a sheet's title, short enough for one line on a phone. */
const short = (quote: string) => (quote.length > 34 ? `${quote.slice(0, 32)} …` : quote);

/**
 * The list of comments, and on a phone the comment being written: a dialog, which is a sheet on a phone. A comment
 * chosen in the list opens at its passage. Closing the sheet by hand keeps an unfinished draft for the next time the
 * writer opens comments.
 */
export function CommentSheet(props: { ui: CommentsUi; open: boolean; onOpenChange: (open: boolean) => void }) {
  const ui = props.ui;
  const t = () => ui.t();
  // Cards keep their identity across reloads, so a reply being typed survives a live update.
  const ids = createMemo(() => ui.visible().map((item) => item.id), [], { equals: (a, b) => a.join() === b.join() });
  const title = () => {
    const draft = ui.draft();
    return draft ? t().commentOn({ quote: short(draft.quote) }) : t().open({ count: ui.counts().open });
  };
  const list = () => (
    <Show when={!ui.store.error()} fallback={<CommentsFailed text={t().notLoaded} onRetry={() => void ui.store.refresh()} />}>
      <Show when={ui.store.projection()} fallback={<CommentsLoading rows={3} />}>
        <Show when={ui.counts().resolved || ids().length}>
          <div class="notebook-comments-sheet" aria-live="polite">
            <Show when={ui.counts().resolved}>
              <button
                type="button"
                class="notebook-comments__toggle notebook-comments-sheet__toggle"
                onClick={() => ui.setShowResolved(!ui.showResolved())}
              >
                {ui.showResolved() ? t().hideResolved : t().resolvedCount({ count: ui.counts().resolved })}
              </button>
            </Show>
            <For each={ids()}>{(id) => <Show when={ui.byId(id)}>{(item) => <CommentCard ui={ui} item={item()} />}</Show>}</For>
          </div>
        </Show>
        <Show when={!ids().length}>
          <CommentsEmpty text={ui.counts().resolved ? t().noOpen : ui.canWrite() ? t().emptyOffer : t().emptyReader} />
        </Show>
      </Show>
    </Show>
  );
  return (
    <CommentsDialog title={title()} open={props.open} onOpenChange={props.onOpenChange} closeLabel={t().close}>
      <Show
        when={!ui.draft()}
        fallback={
          <div class="notebook-comments-sheet">
            <CommentComposer ui={ui} />
          </div>
        }
      >
        {list()}
      </Show>
    </CommentsDialog>
  );
}
