import { Button, useLocale } from "@k2b/ui/v2";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import type { AssistantQueueEntry, AssistantQueueProps } from "../AssistantQueue";
import { queueMessages } from "../queue-messages";

/**
 * Queued messages on the v2 page, as the approved mockup v2-assistant-panel-tabs v24 draws them (`.queue`): a box
 * between the plan and the field. Its head is built like the plan's above it: one button with the sign, "Vorgemerkt",
 * the count in grey, the next message while it is closed, and the chevron. Open, every entry is a row of one grid: the
 * words on the field's text edge, then a fixed column of three plain symbols, a pencil for one's own ("Bearbeiten"), an
 * x ("Entfernen") and an arrow ("Jetzt senden"); a row that is not one's own keeps the pencil's place empty, so every
 * symbol stands where the one above it stands (Valentin, review of v2 and v3).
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
  const failure = (entry: AssistantQueueEntry) =>
    stateOf(entry) !== "failed" ? null : entry.retrying ? t().dispatchRetrying : entry.error ? t().dispatchFailed : t().notSent;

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
              <span class="gq-text" aria-hidden={open() ? "true" : undefined}>
                {open() ? "" : next().text}
              </span>
            </span>
            <i class={open() ? "ti ti-chevron-up" : "ti ti-chevron-down"} aria-hidden="true" />
          </button>
          <Show when={!open() && failure(next())}>{(words) => <p class="gq-bad">{words()}</p>}</Show>
          <Show when={open()}>
            <div class="gq-list" id={listId}>
              <For each={props.entries}>
                {(entry) => {
                  // each symbol is named by its deed and then by its message, so the rows' buttons are told apart
                  const about = createUniqueId();
                  const failed = () => stateOf(entry) === "failed";
                  return (
                    <div class="gq-item" data-state={stateOf(entry)}>
                      <div class="gq-item__text">
                        <span id={about}>{entry.text}</span>
                        <Show when={failure(entry) ?? origin(entry)}>
                          {(line) => <small data-bad={failure(entry) ? "" : undefined}>{line()}</small>}
                        </Show>
                      </div>
                      <Show when={entry.authorIsViewer}>
                        <Button
                          variant="ghost"
                          icon="pencil"
                          label={t().edit}
                          about={about}
                          disabled={locked()}
                          onClick={() => props.onEdit(entry)}
                        />
                      </Show>
                      <Button
                        variant="ghost"
                        icon="x"
                        label={t().remove}
                        about={about}
                        disabled={locked()}
                        onClick={() => props.onRemove(entry)}
                      />
                      <Button
                        variant="ghost"
                        icon={failed() ? "refresh" : "arrow-up"}
                        label={failed() ? t().retrySendNow : t().sendNow}
                        about={about}
                        busy={stateOf(entry) === "sending"}
                        disabled={locked()}
                        onClick={() => props.onSendNow(entry)}
                      />
                    </div>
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
