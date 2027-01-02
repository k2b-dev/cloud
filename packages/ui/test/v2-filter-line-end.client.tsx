import { createSignal, For, type JSX, Show } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, FilterBar, Inline, Input, ListOrder, Pane, Section, Table, Text, Tools, Workspace } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

// The end of a FilterBar's search line (src/v2/filter-line-end.browser.test.ts): one bar per case, each above a table.
// The quick filter is long, so the search field gives up room and the line is full. `__k2End(true)` lets something come
// into the end of every "later" case, and `__k2End(false)` takes it away again.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2End?: (on: boolean) => void;
  }
}

const query = defineListQuery({
  key: "runs",
  search: { label: "Suche" },
  sort: { options: { name: { label: "Name" } }, default: { field: "name", direction: "asc" } },
  fields: { failed: field.bool({ label: "Fehlgeschlagen", labels: { yes: "Ja", no: "Nein" } }) },
});

const [state, setState] = createSignal(query.parse("").state);
const [words, setWords] = createSignal("");
const [on, setOn] = createSignal(false);
window.__k2End = setOn;

const order = () => <ListOrder history="manual" query={query} state={state()} onChange={setState} sort={false} grouping={false} />;
const count = () => <Text muted>12 von 1.284</Text>;
/** What the end of the bar holds; `undefined`: the bar has no end. */
const ends: Record<string, (() => JSX.Element) | undefined> = {
  none: undefined,
  false: () => false,
  show: () => <Show when={false}>{count()}</Show>,
  order,
  tools: () => (
    <Tools>
      <Show when={false}>{count()}</Show>
    </Tools>
  ),
  inline: () => <Inline>{false}</Inline>,
  nested: () => (
    <Inline>
      <Tools>{false}</Tools>
    </Inline>
  ),
  later: () => <Show when={on()}>{count()}</Show>,
  count,
};
const kinds = ["below", "plain", "toolbar"] as const;

const root = document.getElementById("root");
if (!root) throw new Error("filter line end: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Übertragungen">
          <For each={kinds}>
            {(kind) => (
              <For each={Object.entries(ends)}>
                {([name, end]) => {
                  const shared = {
                    query,
                    history: "manual" as const,
                    onChange: setState,
                    get state() {
                      return state();
                    },
                    get quick() {
                      return (
                        <Button icon="alert-circle" pressed={false} onClick={() => {}}>
                          1.284 fehlgeschlagene Übertragungen des letzten Monats ansehen
                        </Button>
                      );
                    },
                    ...(end && {
                      get end() {
                        return end();
                      },
                    }),
                  };
                  const search = () => (
                    <Input type="search" icon="search" label="Suche" placeholder="Suche" value={words()} onInput={setWords} />
                  );
                  return (
                    <Section title={`${kind} ${name}`}>
                      <div data-case={`${kind}-${name}`}>
                        {kind === "below" ? (
                          <FilterBar {...shared} search={search()} statements="below" />
                        ) : kind === "plain" ? (
                          <FilterBar {...shared} search={search()} />
                        ) : (
                          <FilterBar {...shared} variant="toolbar" />
                        )}
                        <Table
                          label={`${kind} ${name}`}
                          rows={["Lager Süd"]}
                          columns={[{ title: "Ziel", cell: (row) => row, rest: true }]}
                        />
                      </div>
                    </Section>
                  );
                }}
              </For>
            )}
          </For>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
