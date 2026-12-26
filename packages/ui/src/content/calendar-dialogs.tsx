import { createSignal, For, Show } from "solid-js";
import { dialogCore } from "../feedback/dialog-core";
import { DialogHeader } from "../feedback/prompts";
import { parseGoTo } from "../v2/time-calendar/go-to";
import type { CalendarCommand } from "./Calendar";
import type { CalendarMessages } from "./calendar-messages";
import { Kbd } from "./Kbd";

/**
 * The calendar's shortcuts: the same list the host registers for its dispatcher and its help. `alternatives` names
 * other keys the calendar itself handles for a command, such as the arrow keys that page like J and K.
 */
export const openCalendarShortcuts = (
  commands: readonly CalendarCommand[],
  messages: CalendarMessages,
  alternatives: Readonly<Record<string, string>> = {},
) =>
  dialogCore.open<void>(
    (close) => (
      <div class="k2b-dialog__panel">
        <DialogHeader title={messages.calendarShortcuts} icon="ti ti-keyboard" close={() => close()} />
        <div class="k2b-dialog__body">
          <dl class="k2b-calendar-shortcuts">
            <For each={commands.filter((command) => command.shortcut)}>
              {(command) => (
                <>
                  <dt>
                    <Kbd keys={command.shortcut!} />
                    <Show when={alternatives[command.id]}>
                      {(other) => (
                        <>
                          <span class="k2b-calendar-shortcuts__or">/</span>
                          <Kbd keys={other()} />
                        </>
                      )}
                    </Show>
                  </dt>
                  <dd>{command.label}</dd>
                </>
              )}
            </For>
          </dl>
          <p class="k2b-calendar-shortcuts__note">{messages.calendarShortcutsNote}</p>
        </div>
      </div>
    ),
    { panelClassName: "k2b-dialog k2b-dialog--small", ariaLabel: messages.calendarShortcuts },
  );

/** Go to: a field that reads a date or a week number and names the day it found before the reader goes there. */
export const openCalendarGoTo = (props: {
  messages: CalendarMessages;
  today: string;
  describe: (key: string) => string;
  onGo: (key: string) => void;
}) =>
  dialogCore
    .open<string>(
      (close) => {
        const [text, setText] = createSignal("");
        const result = () => parseGoTo(text(), props.today);
        return (
          <form
            class="k2b-dialog__panel"
            onSubmit={(event) => {
              event.preventDefault();
              const key = result();
              if (key) close(key);
            }}
          >
            <DialogHeader title={props.messages.calendarCommandGoTo} icon="ti ti-calendar-search" close={() => close()} />
            <div class="k2b-dialog__body k2b-calendar-goto">
              <input
                class="k2b-calendar-goto__input"
                type="text"
                autocomplete="off"
                spellcheck={false}
                aria-label={props.messages.calendarCommandGoTo}
                aria-describedby="k2b-calendar-goto-hint"
                placeholder={props.messages.calendarGoToPlaceholder}
                value={text()}
                onInput={(event) => setText(event.currentTarget.value)}
              />
              <p class="k2b-calendar-goto__preview" id="k2b-calendar-goto-hint" aria-live="polite" data-ok={result() ? "true" : undefined}>
                <Show when={result()} fallback={text().trim() ? props.messages.calendarGoToUnknown : props.messages.calendarGoToHint}>
                  {(key) => `→ ${props.describe(key())}`}
                </Show>
              </p>
            </div>
            <footer class="k2b-dialog__actions">
              <button type="submit" class="k2b-button" data-variant="primary" data-size="sm" disabled={!result()}>
                {props.messages.calendarGoToGo}
              </button>
            </footer>
          </form>
        );
      },
      { panelClassName: "k2b-dialog k2b-dialog--small", ariaLabel: props.messages.calendarCommandGoTo, initialFocus: "first-input" },
    )
    .then((key) => {
      if (key) props.onGo(key);
    });
