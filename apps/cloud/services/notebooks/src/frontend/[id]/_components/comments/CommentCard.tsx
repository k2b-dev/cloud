import { CloudAvatar } from "@k2b/cloud/account/ui";
import { isComposingKey } from "@k2b/stdlib/browser";
import { useLocale } from "@k2b/ui";
import type { MenuItem } from "@k2b/ui/v2";
import { createSignal, For, type JSX, onCleanup, onMount, Show } from "solid-js";
import type { Annotation } from "../../../../lib/annotation-contracts";
import { shortWhen } from "../../../lib/short-when";
import { CommentAction, CommentCorner, CommentField, CommentTools, useFailureToast } from "./comment-controls";
import { type CommentsUi, isOpen, MUTATION_WINDOW_MS } from "./comments-ui";
import type { CardForm } from "./margin-layout";

/** The reader's own time zone decides what is "gestern"; the cards draw in the browser only. */
const timeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

type Person = Annotation["author"];

const Who = (props: { ui: CommentsUi; person: Person; at: string; via: Annotation["via"]; actions?: JSX.Element }) => {
  const t = () => props.ui.t();
  const locale = useLocale();
  const mine = () => props.person.kind === "user" && props.person.id === props.ui.me.id;
  return (
    <div class="notebook-comment__who">
      <CloudAvatar
        username={props.person.name}
        userId={props.person.id}
        avatarHash={props.person.avatarHash ?? null}
        kind={props.person.kind}
        size="xs"
      />
      {/* The name truncates; time and origin move to a second line when they no longer fit beside it. */}
      <span class="notebook-comment__byline">
        <b>{mine() ? t().you : props.person.name}</b>
        <span class="notebook-comment__time" data-via={props.via ?? undefined}>
          <span>
            {shortWhen(props.at, { locale: locale(), timeZone: timeZone() })}
            <Show when={props.via}> ·</Show>
          </span>
          <Show when={props.via}>
            {(via) => (
              <>
                {" "}
                <span>{via() === "assistant" ? t().viaAssistant : t().viaMcp}</span>
              </>
            )}
          </Show>
        </span>
      </span>
      {props.actions}
    </div>
  );
};

/** Minutes left to change a comment, counted down while the card shows it. */
const useMinutesLeft = (createdAt: string) => {
  const left = () => Math.ceil((new Date(createdAt).getTime() + MUTATION_WINDOW_MS - Date.now()) / 60_000);
  const [minutes, setMinutes] = createSignal(left());
  const timer = setInterval(() => setMinutes(left()), 15_000);
  onCleanup(() => clearInterval(timer));
  return minutes;
};

const EditBox = (props: { ui: CommentsUi; item: Annotation }) => {
  const t = () => props.ui.t();
  const written = () => props.ui.written("edit", props.item);
  const text = () => written()?.body ?? props.item.body;
  const minutes = useMinutesLeft(props.item.createdAt);
  const save = () => props.ui.edit(props.item);
  let box!: HTMLDivElement;
  onMount(() => box.querySelector("textarea")?.focus());
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the field inside takes the keys; the wrapper adds ⌘↵ and Escape.
    <div
      ref={box}
      class="notebook-comment__compose"
      onKeyDown={(event) => {
        if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !isComposingKey(event)) {
          event.preventDefault();
          void save();
        }
        if (event.key === "Escape") {
          event.stopPropagation();
          props.ui.cancelEdit(props.item);
        }
      }}
    >
      <CommentField label={t().edit} rows={2} value={text()} onInput={(body) => props.ui.write("edit", props.item, { body })} />
      <Show when={written()?.failed}>
        <p class="notebook-comment__error" role="alert">
          {t().notSaved}
        </p>
      </Show>
      <div class="notebook-comment__row">
        <span class="notebook-comment__hint">{t().editable({ minutes: minutes() })}</span>
        <CommentTools>
          <CommentAction label={t().cancel} onClick={() => props.ui.cancelEdit(props.item)} />
          <CommentAction
            primary
            label={t().save}
            busy={written()?.sending}
            disabled={!text().trim() || minutes() <= 0}
            onClick={() => void save()}
          />
        </CommentTools>
      </div>
    </div>
  );
};

const ReplyBox = (props: { ui: CommentsUi; item: Annotation }) => {
  const t = () => props.ui.t();
  const written = () => props.ui.written("reply", props.item);
  let box!: HTMLDivElement;
  const { id } = props.item;
  onCleanup(() => props.ui.leaveField(id));
  return (
    <div
      ref={box}
      class="notebook-comment__reply"
      onFocusIn={() => props.ui.answer(id)}
      // A card that moves in the page loses the focus for a moment and gets it back (comment-focus.ts).
      onFocusOut={() =>
        queueMicrotask(() => {
          if (!box.contains(document.activeElement)) props.ui.leaveField(id);
        })
      }
    >
      <CommentField
        label={t().replyLabel}
        placeholder={t().reply}
        rows={1}
        value={written()?.body ?? ""}
        // never disabled while it is sent: that would take the cursor, and the next words with it
        onInput={(body) => props.ui.write("reply", props.item, { body, failed: false })}
        onKeyDown={(event) => {
          // Enter sends, Shift+Enter starts a new line; while an input method composes, Enter is its own. Safari reports
          // the Enter that confirms a composition with `isComposing` false but `keyCode` 229.
          if (event.key !== "Enter" || event.shiftKey || isComposingKey(event)) return;
          event.preventDefault();
          void props.ui.reply(props.item);
        }}
      />
      <Show when={written()?.failed}>
        <p class="notebook-comment__error" role="alert">
          {t().notSaved}
        </p>
      </Show>
    </div>
  );
};

/**
 * A suggested replacement for the thread's passage, from the thread itself or from a reply (an agent's, for example):
 * the difference, its state, and on the open card Accept and Reject for people who may write.
 */
const Suggestion = (props: {
  ui: CommentsUi;
  item: Annotation;
  replyId?: string;
  text: string;
  state: "open" | "accepted" | "rejected" | null;
  /** Who accepted or rejected it, and whether through the Assistant. */
  by: Annotation["suggestionStateBy"];
  via: Annotation["suggestionStateVia"];
  active: boolean;
}) => {
  const t = () => props.ui.t();
  const decidable = () => props.active && props.state === "open" && props.item.state === "open" && props.ui.canWrite();
  const preview = () => props.ui.setPreview({ id: props.item.id, replyId: props.replyId });
  return (
    <div class="notebook-comment__suggestion" data-state={props.state ?? undefined}>
      <span class="notebook-comment__label">
        {t().suggestion}
        <Show when={props.state === "rejected" || props.state === "accepted"}>
          {" · "}
          {props.state === "rejected" ? t().suggestionRejected : t().suggestionAccepted}
          <Show when={props.by}>
            {(by) => <> {t().byName({ name: by().kind === "user" && by().id === props.ui.me.id ? t().byYou : by().name })}</>}
          </Show>
          <Show when={props.via}>{(via) => <> · {via() === "assistant" ? t().viaAssistant : t().viaMcp}</>}</Show>
        </Show>
      </span>
      <SuggestionDiff from={props.item.quote} to={props.text} />
      <Show when={decidable()}>
        <div class="notebook-comment__row">
          <CommentTools>
            {/* Pointing at Accept or focusing it shows the text it would write; the wrapper draws no box of its own. */}
            {/* biome-ignore lint/a11y/noStaticElementInteractions: the button inside takes the press; the wrapper only previews. */}
            <span
              class="notebook-comment__preview"
              onMouseEnter={preview}
              onMouseLeave={() => props.ui.setPreview(null)}
              onFocusIn={preview}
              onFocusOut={() => props.ui.setPreview(null)}
            >
              <CommentAction
                primary
                label={t().accept}
                busy={props.ui.busy().has(props.item.id)}
                onClick={() => void props.ui.accept(props.item, undefined, props.replyId)}
              />
            </span>
            <CommentAction
              label={t().reject}
              disabled={props.ui.busy().has(props.item.id)}
              onClick={() => void props.ui.reject(props.item, props.replyId)}
            />
          </CommentTools>
          <span class="notebook-comment__hint">{t().acceptHint}</span>
        </div>
      </Show>
    </div>
  );
};

/** A suggestion as the card shows it: the old passage struck through, the new text after it. */
export const SuggestionDiff = (props: { from: string; to: string }) => (
  <>
    <Show when={props.from}>
      <del class="notebook-comment__del">{props.from}</del>{" "}
    </Show>
    <Show when={props.to}>
      <ins class="notebook-comment__ins">{props.to}</ins>
    </Show>
  </>
);

/** So much a card beside the text shows at rest. A longer thread, or one with a suggestion to decide, waits folded. */
const WHOLE_TEXT = 240;
const WHOLE_REPLIES = 2;

/**
 * One comment in the note's page or in a sheet. Beside the text it stands whole with its reply field, so a click into it
 * moves nothing; a long one is folded until it is opened: the author, the first lines and the number of replies. People
 * who may only read see no actions. `place` is where it stands in the page; in a sheet it has none.
 */
export function CommentCard(props: { ui: CommentsUi; item: Annotation; ref?: (element: HTMLElement) => void; place?: CardForm | null }) {
  const t = () => props.ui.t();
  const item = () => props.item;
  const active = () => props.ui.active() === item().id;
  const resolved = () => !isOpen(item());
  const answered = () => props.ui.answered(item().id);
  const long = () =>
    resolved() ||
    item().suggestionState === "open" ||
    item().replies.length > WHOLE_REPLIES ||
    [item(), ...item().replies].some((entry) => entry.body.length > WHOLE_TEXT || entry.suggestionState === "open");
  const folded = () => !active() && (props.place === undefined || (long() && !answered()));
  const writer = () => props.ui.canWrite();
  const openReplySuggestions = () => item().replies.filter((reply) => reply.suggestionState === "open").length;
  // Replies after the first page load on request and stay while the comment reloads.
  const [more, setMore] = createSignal<{ items: Annotation["replies"]; cursor: string | null } | null>(null);
  const [loadingMore, setLoadingMore] = createSignal(false);
  const failure = useFailureToast();
  const { id } = props.item;
  onCleanup(() => props.ui.leave(id));
  const replies = () => {
    const first = item().replies;
    const seen = new Set(first.map((reply) => reply.id));
    return [...first, ...(more()?.items.filter((reply) => !seen.has(reply.id)) ?? [])];
  };
  const moreCursor = () => (more() ? more()!.cursor : item().repliesNextCursor);
  const loadMore = async (cursor: string) => {
    setLoadingMore(true);
    try {
      const page = await props.ui.store.replies(item().id, cursor);
      setMore((previous) => ({ items: [...(previous?.items ?? []), ...page.items], cursor: page.nextCursor }));
    } catch {
      failure(t().actionFailed);
    } finally {
      setLoadingMore(false);
    }
  };
  const stateBy = () => {
    const by = item().stateBy;
    if (!by) return "";
    return by.kind === "user" && by.id === props.ui.me.id ? t().byYou : by.name;
  };
  const menu = (): MenuItem[] => [
    ...(item().canEdit ? [{ label: t().edit, icon: "pencil", onClick: () => props.ui.setEditing(item().id) }] : []),
    { label: t().copyLink, icon: "link", onClick: () => void props.ui.copyLink(item()) },
    ...(item().canDelete && !item().replies.length
      ? [{ label: t().delete, icon: "trash", danger: true, onClick: () => void props.ui.remove(item()) }]
      : []),
  ];
  const label = () => (item().orphan ? t().deletedPassage({ name: item().author.name }) : t().commentBy({ name: props.ui.nameOf(item()) }));

  return (
    <article
      ref={props.ref}
      class="notebook-comment"
      data-annotation-card={item().id}
      data-active={active() ? "" : undefined}
      data-hover={props.ui.hover() === item().id && !active() ? "" : undefined}
      data-resolved={resolved() ? "" : undefined}
      data-folded={folded() ? "" : undefined}
      data-place={props.place?.form}
      style={props.place ? { top: `${props.place.top}px`, left: `${props.place.left}px` } : undefined}
      tabIndex={0}
      aria-label={label()}
      aria-description={item().orphan ? undefined : t().commentOn({ quote: item().quote })}
      onMouseEnter={() => props.ui.setHover(item().id)}
      onMouseLeave={() => props.ui.setHover(null)}
      onFocus={(event) => props.ui.reach(item().id, event.currentTarget)}
      onBlur={() => props.ui.leave(item().id)}
      onClick={(event) => {
        if (!active() && !(event.target as Element).closest("button, a, textarea, input")) props.ui.setActive(item().id);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target === event.currentTarget) props.ui.setActive(item().id);
      }}
    >
      <Who
        ui={props.ui}
        person={item().author}
        at={item().createdAt}
        via={item().via}
        actions={
          <Show when={writer() && !resolved()}>
            <span class="notebook-comment__actions">
              <CommentCorner
                resolveLabel={t().resolve}
                resolving={props.ui.busy().has(item().id)}
                onResolve={() => void props.ui.resolve(item(), true)}
                menuLabel={t().moreActions}
                items={menu()}
              />
            </span>
          </Show>
        }
      />
      <Show when={item().orphan}>
        <p class="notebook-comment__orphan">
          {t().orphan} <s>„{item().quote}“</s>
        </p>
      </Show>
      <Show
        when={props.ui.editing() === item().id && item().canEdit}
        fallback={
          <Show when={item().body}>
            <p class="notebook-comment__text">
              {item().body}
              <Show when={item().editedAt}>
                {" "}
                <span class="notebook-comment__edited">{t().edited}</span>
              </Show>
            </p>
          </Show>
        }
      >
        <EditBox ui={props.ui} item={item()} />
      </Show>
      <Show when={item().suggestion !== null && item().suggestionState !== "accepted"}>
        <Suggestion
          ui={props.ui}
          item={item()}
          text={item().suggestion ?? ""}
          state={item().suggestionState}
          by={item().suggestionStateBy}
          via={item().suggestionStateVia}
          active={active()}
        />
      </Show>
      <Show when={resolved()}>
        <p class="notebook-comment__state">
          <i class="ti ti-check" aria-hidden="true" />
          {item().state === "accepted" ? t().acceptedBy({ name: stateBy() }) : t().resolvedBy({ name: stateBy() })}
          <Show when={item().stateVia}>{(via) => <> · {via() === "assistant" ? t().viaAssistant : t().viaMcp}</>}</Show>
          <Show when={writer() && item().state === "resolved"}>
            {" · "}
            <button type="button" class="notebook-comment__link" onClick={() => void props.ui.resolve(item(), false)}>
              {t().reopen}
            </button>
          </Show>
        </p>
      </Show>
      <Show
        when={!folded() && (!resolved() || answered())}
        fallback={
          <Show when={item().replies.length && !resolved()}>
            <p class="notebook-comment__more">
              {t().replies({ count: item().replies.length })}
              <Show when={openReplySuggestions()}>{(count) => <> · {t().suggestionCount({ count: count() })}</>}</Show>
            </p>
          </Show>
        }
      >
        <Show when={replies().length}>
          <ul class="notebook-comment__replies">
            <For each={replies()}>
              {(reply) => (
                <li>
                  <Who ui={props.ui} person={reply.author} at={reply.createdAt} via={reply.via} />
                  <Show when={reply.body}>
                    <p class="notebook-comment__text">
                      {reply.body}
                      <Show when={reply.editedAt}>
                        {" "}
                        <span class="notebook-comment__edited">{t().edited}</span>
                      </Show>
                    </p>
                  </Show>
                  <Show when={reply.suggestion !== null}>
                    <Suggestion
                      ui={props.ui}
                      item={item()}
                      replyId={reply.id}
                      text={reply.suggestion ?? ""}
                      state={reply.suggestionState}
                      by={reply.suggestionStateBy}
                      via={reply.suggestionStateVia}
                      active={active()}
                    />
                  </Show>
                </li>
              )}
            </For>
          </ul>
        </Show>
        <Show when={moreCursor()}>
          {(cursor) => (
            <div class="notebook-comment__row">
              <CommentTools>
                <CommentAction label={t().moreReplies} busy={loadingMore()} onClick={() => void loadMore(cursor())} />
              </CommentTools>
            </div>
          )}
        </Show>
        <Show when={writer()}>
          <ReplyBox ui={props.ui} item={item()} />
        </Show>
      </Show>
    </article>
  );
}
