import { createMemo, For, Show } from "solid-js";
import { useCalendar } from "./calendar";
import type { Entry } from "./entries";
import { EntryLink } from "./entry";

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
                <EntryLink entry={one()} look="row" when={props.when(one())} place={props.place} tab />
              </div>
            )}
          </Show>
        );
      }}
    </For>
  );
};
