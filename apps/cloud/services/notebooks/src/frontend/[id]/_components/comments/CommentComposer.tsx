import { CloudAvatar } from "@k2b/cloud/account/ui";
import { isComposingKey } from "@k2b/stdlib/browser";
import { Show } from "solid-js";
import { SuggestionDiff } from "./CommentCard";
import { CommentAction, CommentField, CommentKeys, CommentTools } from "./comment-controls";
import type { CommentsUi } from "./comments-ui";
import type { CardForm } from "./margin-layout";

/**
 * Writing a new comment at its passage: the text, an optional replacement for the passage with its difference, and
 * the save that keeps the text when it fails.
 */
export function CommentComposer(props: { ui: CommentsUi; ref?: (element: HTMLElement) => void; place?: CardForm | null }) {
  const t = () => props.ui.t();
  const draft = () => props.ui.draft();
  const update = (patch: { body: string } | { suggestion: string }) =>
    props.ui.setDraft((current) => current && { ...current, ...patch, failed: false });
  const changed = () => {
    const current = draft();
    return !!current && current.suggestion !== null && current.suggestion !== current.quote;
  };
  const ready = () => !!draft()?.body.trim() || changed();
  const keys = (event: KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter" && !isComposingKey(event)) {
      event.preventDefault();
      void props.ui.saveDraft();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.ui.cancelDraft();
    }
  };
  return (
    <Show when={draft()}>
      {(current) => (
        <section
          ref={(element) => {
            props.ref?.(element);
            requestAnimationFrame(() => element.querySelector("textarea")?.focus({ preventScroll: true }));
          }}
          class="notebook-comment"
          data-active=""
          data-composer=""
          data-place={props.place?.form}
          style={props.place ? { top: `${props.place.top}px`, left: `${props.place.left}px` } : undefined}
          aria-label={t().commentLabel}
          onKeyDown={keys}
        >
          <div class="notebook-comment__who">
            <CloudAvatar username={props.ui.me.name} userId={props.ui.me.id} size="xs" />
            <b>{t().you}</b>
          </div>
          <div class="notebook-comment__compose">
            <CommentField
              label={t().commentLabel}
              placeholder={t().write}
              rows={3}
              value={current().body}
              disabled={current().saving}
              onInput={(body) => update({ body })}
            />
            <Show
              when={current().suggestion !== null}
              fallback={
                <button type="button" class="notebook-comment__suggest" onClick={() => update({ suggestion: current().quote })}>
                  <i class="ti ti-pencil" aria-hidden="true" />
                  {t().suggest}
                </button>
              }
            >
              <CommentField
                shownLabel
                label={t().replaceWith}
                rows={2}
                value={current().suggestion ?? ""}
                disabled={current().saving}
                onInput={(suggestion) => update({ suggestion })}
              />
              <p class="notebook-comment__diff" aria-live="polite">
                <Show when={changed()} fallback={<span class="notebook-comment__hint">{t().diffHint}</span>}>
                  <SuggestionDiff from={current().quote} to={current().suggestion ?? ""} />
                </Show>
              </p>
            </Show>
            <Show when={current().to <= current().from}>
              <p class="notebook-comment__error" role="alert">
                {t().orphan} {current().quote}
              </p>
            </Show>
            <Show when={current().failed}>
              <p class="notebook-comment__error" role="alert">
                {t().notSaved}
              </p>
            </Show>
            <div class="notebook-comment__row">
              <span class="notebook-comment__hint">
                <CommentKeys keys="mod+enter" />
              </span>
              {/* each in its own place, so the second one wraps in a narrow card */}
              <CommentTools>
                <CommentAction label={t().cancel} disabled={current().saving} onClick={() => props.ui.cancelDraft()} />
              </CommentTools>
              <CommentTools>
                <CommentAction
                  primary
                  label={current().failed ? t().retry : t().comment}
                  busy={current().saving}
                  disabled={!ready() || current().to <= current().from}
                  onClick={() => void props.ui.saveDraft()}
                />
              </CommentTools>
            </div>
          </div>
        </section>
      )}
    </Show>
  );
}
