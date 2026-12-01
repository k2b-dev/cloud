import { dates } from "@k2b/stdlib";
import { useLocale } from "@k2b/ui";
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
  const listId = `gq-${Math.random().toString(36).slice(2, 10)}`;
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
    if (source.kind === "wakeup")
      return `${source.name} ${dates.formatTime(source.scheduledAt, { locale: locale(), timeZone: props.timeZone ?? "UTC" })}`;
    if (source.kind === "automation") return source.named === false ? t().fromUnnamedAutomation : t().fromAutomation({ name: source.name });
    return source.kind === "chat" ? t().fromChat({ name: source.name }) : source.name;
  };
  const failure = (entry: AssistantQueueEntry) =>
    stateOf(entry) !== "failed" ? null : entry.retrying ? t().dispatchRetrying : entry.error ? t().dispatchFailed : t().notSent;

  const Send = (send: { entry: AssistantQueueEntry }) => (
    <Show
      when={stateOf(send.entry) !== "sending"}
      fallback={
        <span class="gq-busy" role="status">
          <i class="ti ti-loader-2 k2b-spin" aria-hidden="true" />
          {t().sending}
        </span>
      }
    >
      <button type="button" class="gq-btn" disabled={locked()} onClick={() => props.onSendNow(send.entry)}>
        <i class="ti ti-send" aria-hidden="true" />
        {stateOf(send.entry) === "failed" ? t().retrySendNow : t().sendNow}
      </button>
    </Show>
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
            {/* Always there, also for one entry: the list is the way to remove or edit it. */}
            <button
              type="button"
              class="gq-btn gq-ghost"
              aria-expanded={open()}
              aria-controls={listId}
              onClick={() => setOpen(!open())}
            >
              {open() ? t().showLess : props.entries.length > 1 ? t().showAllCount({ count: props.entries.length }) : t().showAllShort}
            </button>
            <Show when={!open()}>
              <Send entry={next()} />
            </Show>
          </div>
          <Show when={!open() && failure(next())}>{(words) => <p class="gq-bad">{words()}</p>}</Show>
          <Show when={open()}>
            <div class="gq-list" id={listId}>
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
                      <button type="button" class="gq-btn gq-ghost" disabled={locked()} onClick={() => props.onEdit(entry)}>
                        {t().edit}
                      </button>
                    </Show>
                    <button type="button" class="gq-btn gq-ghost" disabled={locked()} onClick={() => props.onRemove(entry)}>
                      {t().remove}
                    </button>
                    <Send entry={entry} />
                  </div>
                )}
              </For>
              <p class="gq-order">{t().order}</p>
            </div>
          </Show>
        </section>
      )}
    </Show>
  );
}
