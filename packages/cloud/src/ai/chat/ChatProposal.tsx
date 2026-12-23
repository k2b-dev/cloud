import { Button, Checkbox, IconButton } from "@k2b/ui";
import { createMemo, For, Show } from "solid-js";
import type { ChatProposal as Proposal } from "../../approvals/chat-proposal";
import { BlockTree } from "../../blocks/BlockTree";
import { actionMessages } from "./action-messages";
import { MessageDraft, messageDraft, subject } from "./message-draft";

/** A bound review in the conversation. The dialog still holds the complete snapshot, links and any deferred content. */
export function ChatProposal(props: Proposal) {
  const controls = props.controls;
  const t = () => actionMessages(props.card.locale);
  const editing = () => props.draft.editable;
  const item = () => subject(props.card);
  const draft = createMemo(() => messageDraft(props.card));
  const blocks = createMemo(() => (props.card.contentRef ? [] : (props.card.view?.slice(draft() ? 1 : 0) ?? [])));
  const title = () => (editing() ? t().editingDraft : item()?.title || props.card.questionText);
  /** The question in words, below a heading that only names the item, unless the letter already says it all. */
  const question = () =>
    item() && (!draft() || props.card.slotValues?.times.length || !draft()?.context?.length) ? props.card.questionText : undefined;
  const danger = () => props.card.confirm.variant === "danger";
  const sending = () => props.card.reason.code === "sends";
  const locked = () => controls.waiting || Boolean(controls.pending);
  const details = () => (
    <IconButton size="sm" label={t().seeEverything} onClick={controls.details}>
      <i class="ti ti-info-circle" aria-hidden="true" />
    </IconButton>
  );
  return (
    <div class="chat-proposal-container">
      <section
        class="cloud-approval-frame chat-proposal"
        data-approval-frame=""
        data-chat-approval=""
        data-state="open"
        data-mode={editing() ? "edit" : "approve"}
        data-chat-anchor={controls.anchorId}
        data-k2b-primary="ai"
        data-send={sending() ? "" : undefined}
        aria-label={`${t().approvalKind} · ${props.card.app.name}`}
        tabIndex={-1}
        ref={controls.ref}
      >
        <div class="chat-proposal__head">
          <i class={item()?.icon ?? props.card.app.icon} aria-hidden="true" />
          <h3 data-chat-question={question() ? undefined : ""}>{title()}</h3>
          <Show when={!editing()}>
            <Show when={controls.edit}>
              {(edit) => (
                <Button
                  data-approval-edit=""
                  variant="ghost"
                  size="sm"
                  aria-label={t().editDraft}
                  disabled={locked()}
                  onClick={() => edit()()}
                >
                  <i class="ti ti-pencil" aria-hidden="true" />
                  <span>{t().editDraft}</span>
                </Button>
              )}
            </Show>
            <Show when={!draft()}>{details()}</Show>
          </Show>
        </div>
        <Show when={question()}>
          {(words) => (
            <p class="chat-proposal__question" data-chat-question="">
              {words()}
            </p>
          )}
        </Show>
        <Show when={draft()}>
          {(letter) => (
            <MessageDraft
              letter={letter()}
              title={item()?.title}
              times={props.card.slotValues?.times}
              draft={props.draft}
              pending={Boolean(controls.pending)}
            />
          )}
        </Show>
        <Show when={blocks().length}>
          <BlockTree blocks={blocks()} host="review" locale={props.card.locale} timeZone={props.card.timeZone} draft={props.draft} />
        </Show>
        <For each={props.card.consequences}>
          {(line) => (
            <p class="chat-proposal__consequence">
              <Show when={line.mark || danger()}>
                <i
                  class={line.mark === "removed" ? "ti ti-minus" : line.mark === "added" ? "ti ti-plus" : "ti ti-alert-triangle"}
                  aria-hidden="true"
                />
              </Show>
              {line.plain}
            </p>
          )}
        </For>
        <Show when={!editing() && controls.remember}>
          {(remember) => (
            <Checkbox
              label={remember().label}
              value={controls.remembered}
              onValueChange={controls.setRemembered}
              disabled={controls.disabled}
            />
          )}
        </Show>
        <div class="chat-proposal__foot">
          <div class="chat-proposal__reason" role={controls.error ? "alert" : "status"}>
            <Show when={danger() && !editing() && !props.card.consequences?.length}>
              <i class="ti ti-alert-triangle" aria-hidden="true" />
            </Show>
            {controls.reason}
            <Show when={draft() && !editing()}>{details()}</Show>
            <Show when={props.card.contentRef && !editing()}>
              <button type="button" class="k2b-text-link" onClick={controls.details}>
                {t().seeEverything}
              </button>
            </Show>
          </div>
          <div class="chat-proposal__answers" data-chat-answers="">
            <Button
              variant="ghost"
              wrap
              disabled={locked()}
              onClick={() => (editing() ? controls.cancel(props.cancel) : controls.decline())}
            >
              {editing() ? t().cancelEdit : props.card.decline}
            </Button>
            <Show
              when={!editing()}
              fallback={
                <Button
                  data-approval-primary=""
                  variant="ai"
                  wrap
                  loading={controls.pending === "confirm"}
                  disabled={controls.disabled}
                  onClick={controls.confirm}
                >
                  <i class="ti ti-check" aria-hidden="true" />
                  {t().applyDraft}
                </Button>
              }
            >
              <Button
                data-approval-primary=""
                variant={props.card.confirm.variant}
                wrap
                loading={controls.pending === "confirm"}
                disabled={controls.disabled}
                onClick={controls.confirm}
              >
                <i
                  class={sending() ? "ti ti-send" : props.card.reason.code === "deletes" ? "ti ti-trash" : "ti ti-check"}
                  aria-hidden="true"
                />
                {props.card.confirm.label}
              </Button>
            </Show>
          </div>
        </div>
      </section>
    </div>
  );
}
