import { IconButton, useLocale } from "@k2b/ui";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import type { AssistantQueueEntry, AssistantQueueProps } from "../AssistantQueue";
import { queueMessages, senderRefusal } from "../queue-messages";

// the sign of an entry someone or something else queued; one's own entries carry none
const ORIGIN_ICON: Record<AssistantQueueEntry["origin"]["kind"], string> = {
  person: "ti ti-user",
  automation: "ti ti-feat-code",
  wakeup: "ti ti-alarm",
  chat: "ti ti-sparkles",
};

/**
 * Queued messages on the v2 page, as the approved mockup v2-assistant-panel-tabs v24 draws them (`.queue`): a box
 * between the plan and the field. Its head is built like the plan's above it: one button with the sign, "Vorgemerkt",
 * the count in grey, the next message while it is closed, and the chevron. Open, every entry is a row of one grid and
 * one line: the words on the field's text edge, cut with an ellipsis and whole in their title,
 * then a fixed column of three plain symbols, a pencil ("Bearbeiten"), an x ("Entfernen") and an arrow ("Jetzt senden");
 * what the server does not let the viewer do keeps its place empty. A row that somebody or something else wrote shows its
 * origin as a small sign before the words (a wake-up's alarm clock), named for screen readers and in its title. A failed entry stays one
 * line: its arrow turns into the retry symbol in the error colour, and the failure is in that symbol's name and tooltip.
 * An entry whose sender may not go on has no retry symbol, because the same sender cannot send it. A failed entry without
 * that symbol says below its line why it was not sent, and the pencil brings it back into the field also when a program
 * sent it. Whoever cannot do what the reason advises reads only that it was not sent.
 * Styles: `styles/composer.port.css` (`.gq-*`).
 */
export default function AssistantQueueBoxV2(props: Omit<AssistantQueueProps, "layout" | "end">) {
  const locale = useLocale();
  const t = () => queueMessages.resolve([locale()]).t;
  const [open, setOpen] = createSignal(false);
  const listId = createUniqueId();
  const stateOf = (entry: AssistantQueueEntry) =>
    props.sendingId === entry.id || entry.state === "sending"
      ? "sending"
      : props.failedIds.has(entry.id) || entry.state === "failed"
        ? "failed"
        : "pending";
  const locked = () => props.busy || props.entries.some((entry) => stateOf(entry) === "sending");
  const origin = (entry: AssistantQueueEntry): string | null => {
    if (entry.authorIsViewer) return null;
    const source = entry.origin;
    if (source.kind === "wakeup") return t().fromWakeup({ name: source.name });
    if (source.kind === "automation") return source.named === false ? t().fromUnnamedAutomation : t().fromAutomation({ name: source.name });
    return source.kind === "chat" ? t().fromChat({ name: source.name }) : source.name;
  };
  // the error itself decides, whatever the viewer reads about it: the same sender cannot send it again
  const sendable = (entry: AssistantQueueEntry) => entry.maySend && !(stateOf(entry) === "failed" && senderRefusal(entry.error));
  const failure = (entry: AssistantQueueEntry) => {
    if (stateOf(entry) !== "failed") return null;
    const refusal = senderRefusal(entry.error);
    if (refusal) return entry.mayEdit ? t()[refusal] : t().notSent;
    if (entry.retrying) return t().dispatchRetrying;
    if (entry.error === "project_file_gone") return entry.mayEdit ? t().projectFileGone : t().notSent;
    return entry.error && entry.maySend ? t().dispatchFailed : t().notSent;
  };
  // the retry symbol says why it is there: "Nicht gesendet. Erneut senden"
  const retryLabel = (words: string) => `${/[.!?]$/.test(words) ? words : `${words}.`} ${t().retrySendNow}`;
  // A row's plain symbol in its fixed place: named by its deed and then by its message, so the rows' buttons are told
  // apart. The box is drawn in the chat's Canvas, so it uses the shared v1 control rather than importing v2 here.
  const Deed = (deed: {
    slot: "edit" | "remove" | "send";
    icon: string;
    label: string;
    about: string;
    busy?: boolean;
    onClick: () => void;
  }) => {
    const self = createUniqueId();
    return (
      <IconButton
        id={self}
        class={`gq-deed gq-deed--${deed.slot}`}
        size="sm"
        label={deed.label}
        aria-labelledby={`${self} ${deed.about}`}
        loading={deed.busy}
        disabled={locked()}
        onClick={() => deed.onClick()}
      >
        <i class={`ti ti-${deed.icon}`} aria-hidden="true" />
      </IconButton>
    );
  };

  return (
    <Show when={props.entries[0]}>
      {(next) => (
        <section class="gq" aria-label={t().queuedMessages} data-open={open() ? "" : undefined}>
          <button
            type="button"
            class="gq-head"
            aria-expanded={open()}
            aria-controls={open() ? listId : undefined}
            onClick={() => setOpen(!open())}
          >
            <span class="gq-head__start">
              <i class="ti ti-clock-hour-4" aria-hidden="true" />
              <span class="gq-label">{t().queued}</span>
              <span class="gq-count">{props.entries.length}</span>
              <Show when={!open() && props.entries.map(failure).find(Boolean)}>
                {(words) => (
                  <i class="ti ti-alert-circle gq-sign" data-bad="" title={words()}>
                    <span class="sr-only">{words()}</span>
                  </i>
                )}
              </Show>
              <span class="gq-text" aria-hidden={open() ? "true" : undefined}>
                {open() ? "" : next().text}
              </span>
            </span>
            <i class={open() ? "ti ti-chevron-up" : "ti ti-chevron-down"} aria-hidden="true" />
          </button>
          <Show when={open()}>
            <div class="gq-list" id={listId}>
              <For each={props.entries}>
                {(entry) => {
                  // each symbol is named by its deed and then by its message, so the rows' buttons are told apart
                  const about = createUniqueId();
                  const failed = () => stateOf(entry) === "failed";
                  return (
                    <>
                      <div class="gq-item" data-state={stateOf(entry)}>
                        <div class="gq-item__text">
                          <Show when={origin(entry)}>
                            {(words) => (
                              <i class={`${ORIGIN_ICON[entry.origin.kind]} gq-sign`} title={words()}>
                                <span class="sr-only">{words()}</span>
                              </i>
                            )}
                          </Show>
                          <span id={about} title={entry.text}>
                            {entry.text}
                          </span>
                        </div>
                        <Show when={entry.mayEdit}>
                          <Deed slot="edit" icon="pencil" label={t().edit} about={about} onClick={() => props.onEdit(entry)} />
                        </Show>
                        <Show when={entry.mayRemove}>
                          <Deed slot="remove" icon="x" label={t().remove} about={about} onClick={() => props.onRemove(entry)} />
                        </Show>
                        <Show when={sendable(entry)}>
                          <Deed
                            slot="send"
                            icon={failed() ? "refresh" : "arrow-up"}
                            label={failed() ? retryLabel(failure(entry) ?? t().notSent) : t().sendNow}
                            about={about}
                            busy={stateOf(entry) === "sending"}
                            onClick={() => props.onSendNow(entry)}
                          />
                        </Show>
                      </div>
                      <Show when={!sendable(entry) && failure(entry)}>{(words) => <p class="gq-reason">{words()}</p>}</Show>
                    </>
                  );
                }}
              </For>
            </div>
          </Show>
        </section>
      )}
    </Show>
  );
}
