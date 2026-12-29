import { createMemo, For, Show } from "solid-js";
import { useCalendar } from "./calendar";
import type { Entry } from "./entries";
import { EntryLink } from "./entry";
import type { Words } from "./words";

/**
 * Wide times as text for the style sheet, which gives every time the width of one of them. So all titles begin at the same
 * place in every language, also when more entries come. `widest` goes from the morning into the evening. On a phone it
 * would take the room of the titles, so there `usual` counts, and a time that is longer takes two lines.
 */
export const timeWidths = (words: Words) => ({
  "--tcal-widest-time": JSON.stringify(words.times(10 * 60 + 30, 22 * 60 + 30)),
  "--tcal-usual-time": JSON.stringify(words.times(10 * 60 + 30, 11 * 60 + 30)),
});

/** A time that takes two lines keeps an hour and its AM or PM together. */
const joined = (when: string | undefined) => when?.replace(/ (?=[AP]M)/g, "\u00a0");

/** Entries below each other. Each keeps its element for as long as it is there, whatever else changes about it. */
export const EntryRows = (props: { entries: readonly Entry[]; when: (entry: Entry) => string | undefined; place?: boolean }) => {
  const calendar = useCalendar();
  const ids = createMemo(() => props.entries.map((entry) => entry.id), undefined, {
    equals: (a, b) => a.length === b.length && a.every((id, at) => id === b[at]),
  });
  return (
    <For each={ids()}>
      {(id) => {
        const entry = createMemo((last: Entry | undefined) => calendar.index().get(id) ?? last);
        return (
          <Show when={entry()}>
            {(one) => (
              <div class="k2-tcal-row">
                <EntryLink entry={one()} look="row" when={joined(props.when(one()))} place={props.place} tab />
              </div>
            )}
          </Show>
        );
      }}
    </For>
  );
};
