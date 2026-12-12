import { Button, Disclosure, useLocale } from "@k2b/ui/v2";
import { createSignal, For, Show } from "solid-js";
import type { AssistantQueueEntry, AssistantQueueProps } from "../AssistantQueue";
import { queueMessages } from "../queue-messages";

/**
 * Queued messages on the v2 page, as the approved mockup v2-assistant-panel-tabs v24 draws them (`.queue`): a box
 * between the plan and the field. Its head names the next message and sends it with "Jetzt senden"; "Alle n zeigen"
 * opens every entry with "Entfernen" and "Jetzt senden" (and "Bearbeiten" for one's own), then "Der Reihe nach."
 * Styles: `styles/composer.port.css` (`.gq-*`).
 */
export default function AssistantQueueBoxV2(props: Omit<AssistantQueueProps, "layout" | "end">) {
  const locale = useLocale();
  const t = () => queueMessages.resolve([locale()]).t;
  const [open, setOpen] = createSignal(false);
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

  // Framed only in the head; inside the list rows the action stays quiet.
  const Send = (send: { entry: AssistantQueueEntry; quiet?: boolean }) => (
    <Button
      variant={send.quiet ? "ghost" : undefined}
      busy={stateOf(send.entry) === "sending"}
      disabled={locked()}
      onClick={() => props.onSendNow(send.entry)}
    >
      {stateOf(send.entry) === "failed" ? t().retrySendNow : t().sendNow}
    </Button>
  );

  return (
    <Show when={props.entries[0]}>
      {(next) => (
        <section class="gq" aria-label={t().queuedMessages}>
          <div class="gq-head">
            <i class="ti ti-clock-hour-4" aria-hidden="true" />
            <span class="gq-label">
              {t().queued}
              <Show when={open()}>{` · ${props.entries.length}`}</Show>
            </span>
            <span class="gq-text">{open() ? "" : next().text}</span>
            <Disclosure
              title={
                open() ? t().showLess : props.entries.length > 1 ? t().showAllCount({ count: props.entries.length }) : t().showAllShort
              }
              open={open()}
              onOpenChange={setOpen}
            >
              <div class="gq-list">
                <For each={props.entries}>
                  {(entry) => (
                    <div class="gq-item" data-state={stateOf(entry)}>
                      <div class="gq-item__text">
                        <span>{entry.text}</span>
                        <Show when={failure(entry) ?? origin(entry)}>
                          {(line) => <small data-bad={failure(entry) ? "" : undefined}>{line()}</small>}
                        </Show>
                      </div>
                      <Show when={entry.authorIsViewer}>
                        <Button variant="ghost" disabled={locked()} onClick={() => props.onEdit(entry)}>
                          {t().edit}
                        </Button>
                      </Show>
                      <Button variant="ghost" disabled={locked()} onClick={() => props.onRemove(entry)}>
                        {t().remove}
                      </Button>
                      <Send entry={entry} quiet />
                    </div>
                  )}
                </For>
                <p class="gq-order">{t().order}</p>
              </div>
            </Disclosure>
            <Send entry={next()} />
          </div>
          <Show when={!open() && failure(next())}>{(words) => <p class="gq-bad">{words()}</p>}</Show>
        </section>
      )}
    </Show>
  );
}
