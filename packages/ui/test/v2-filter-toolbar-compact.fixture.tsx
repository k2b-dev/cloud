import { createSignal } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Button } from "../src/v2/button";
import { FilterBar } from "../src/v2/filter-bar";
import { defineListQuery, field } from "../src/v2/list-query";
import { Menu } from "../src/v2/menu";

const query = defineListQuery({
  key: "calendar",
  fields: {
    priority: field.choice({
      label: "Priority",
      multiple: false,
      options: [
        { value: "high", label: "High" },
        { value: "low", label: "Low" },
      ],
    }),
    overdue: field.bool({ label: "Overdue", labels: { yes: "Yes", no: "No" } }),
    assigned: field.bool({ label: "Assigned", labels: { yes: "Yes", no: "No" } }),
    posted: field.dateRange({
      label: "Posted",
      presets: [{ value: "today", label: "Today" }],
      now: new Date("2026-12-20T12:00:00Z"),
      max: "today",
    }),
  },
  sort: { fixed: { field: "date", direction: "asc", label: "Date" } },
});

export const Toolbar = (props: { search: string }) => {
  const [state, setState] = createSignal(query.parse(props.search).state);
  const [split, setSplit] = createSignal(new URLSearchParams(props.search).has("split"));
  const [view, setView] = createSignal("Month");
  return (
    <LocaleProvider locale="en">
      <div id="host" style={{ display: "flex", "flex-wrap": "wrap", width: split() ? "240px" : "100%" }}>
        <FilterBar
          variant="toolbar"
          compact={split()}
          query={query}
          state={state()}
          history="manual"
          onChange={setState}
          results="7 events"
          quick={<Button onClick={() => setState(query.parse("overdue=yes").state)}>Overdue</Button>}
          end={
            <Menu variant="text" icon="calendar-month" items={[{ label: "Week", onClick: () => setView("Week") }]}>
              {view()}
            </Menu>
          }
        />
      </div>
      <button type="button" id="split" onClick={() => setSplit(!split())}>
        Toggle split
      </button>
      <output>{query.serialize(state()).toString()}</output>
    </LocaleProvider>
  );
};
