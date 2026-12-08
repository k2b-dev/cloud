import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import Calendar from "../src/content/Calendar";
import { LocaleProvider } from "../src/intl/locale";
import { Button, FilterBar, Menu } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

const query = defineListQuery({
  key: "toolbar",
  fields: { priority: field.choice({ label: "Priority", options: [{ value: "high", label: "High" }], common: true }) },
  sort: { options: { title: { label: "Title" } }, default: { field: "title", direction: "asc" } },
});

const App = () => {
  const [state, setState] = createSignal(query.parse(location.search).state);
  const [count, setCount] = createSignal("14 entries");
  const [date, setDate] = createSignal("2026-12-28");
  let open: (() => Promise<void>) | undefined;
  const help = () =>
    queueMicrotask(() => {
      const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Page menu"]');
      trigger?.focus();
      void open?.().then(() => trigger?.focus());
    });
  return (
    <LocaleProvider locale="en">
      <div class="k2-ui" style="display:flex;flex-direction:column;height:100dvh">
        <div>
          <Menu label="Page menu" items={[{ label: "Keyboard shortcuts", onClick: help }]} />
        </div>
        <Calendar
          date={date()}
          view="week"
          timeZone="UTC"
          dayHours={[7, 21]}
          events={[]}
          viewSwitcher={false}
          shortcutsButton={false}
          controller={(controller) => {
            open = controller.openShortcuts;
          }}
          onCommandsChange={() => {}}
          onDateChange={(day) => setDate(day.toISOString().slice(0, 10))}
          toolbarContent={(calendar) => (
            <div style="display:flex;align-items:center;gap:8px;min-width:0;flex:1">
              <span data-week style="white-space:nowrap;min-width:6ch;flex:none">
                {calendar.weekLabel}
              </span>
              <FilterBar
                variant="toolbar"
                query={query}
                state={state()}
                onChange={setState}
                quick={<a href="#overdue">3 overdue</a>}
                results={count()}
                end={
                  <Button
                    icon="calendar-week"
                    label="Week"
                    onClick={() => setCount(count() === "14 entries" ? "Nothing planned" : "14 entries")}
                  />
                }
              />
            </div>
          )}
        />
      </div>
    </LocaleProvider>
  );
};
render(() => <App />, document.getElementById("root")!);
