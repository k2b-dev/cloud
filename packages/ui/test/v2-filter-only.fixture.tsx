import { createSignal, Show } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { FilterBar } from "../src/v2/filter-bar";
import { defineListQuery, field } from "../src/v2/list-query";

const query = defineListQuery({
  key: "only",
  fields: {
    kind: field.choice({
      label: "Kind",
      multiple: false,
      options: [
        { value: "event", label: "Events" },
        { value: "task", label: "Tasks" },
      ],
    }),
    status: field.choice({
      label: "Status",
      options: [
        { value: "todo", label: "To do" },
        { value: "progress", label: "In progress" },
        { value: "review", label: "Waiting for review" },
      ],
    }),
  },
  sort: { fixed: { field: "date", direction: "asc", label: "Date" } },
});

/** A page that offers its filters elsewhere: it shows the row while something is set or being changed. */
export const Page = (props: { search: string }) => {
  const address = new URLSearchParams(props.search);
  const width = address.get("width");
  address.delete("width");
  const [state, setState] = createSignal(query.parse(address).state);
  const [editing, setEditing] = createSignal(false);
  return (
    <LocaleProvider locale="en">
      <Show when={Object.keys(state().filters).length > 0 || editing()}>
        <div
          id="row"
          style={{ display: "flex", "flex-wrap": "wrap", "align-items": "center", gap: "6px 8px", width: width ? `${width}px` : "100%" }}
        >
          <a href="#late" id="late">
            3 late
          </a>
          <FilterBar
            statements="only"
            query={query}
            state={state()}
            history="manual"
            onChange={setState}
            onOpenChange={setEditing}
            results="7 events"
          />
        </div>
      </Show>
      <output>{query.serialize(state()).toString()}</output>
    </LocaleProvider>
  );
};
