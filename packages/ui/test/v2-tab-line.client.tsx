import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, FilterBar, Inline, Pane, RecordHead, Table, Tabs, Text, Workspace } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

// Every bar of tabs and every row of filters, as `tab-line.browser.test.ts` measures them (`window.__k2TabLine` names
// the case): the words of a tab stand 9 px over its line, its name and count on one baseline; a name beside tabs
// stands on their baseline; a FilterBar in a row of its own has as much room above its first control as at its start.
// - `head`: tabs in a pane's head bar with a deed, the filters set under them in the head's block;
// - `tabsHead`: the tabs as the pane's head, the filters set in a row of their own;
// - `status`: no head, the filters set as the pane's first row;
// - `record`: a record's own head with its tabs, the filters set in a row of their own;
// - `titled`: a head that names its page beside its views, a link behind their line;
// - `statusRow`: no head, a quiet FilterBar with a count at its end: the list's status row (52 px).
export type Case = "head" | "tabsHead" | "status" | "record" | "titled" | "statusRow";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2TabLine?: Case;
  }
}

const query = defineListQuery({
  key: "tab-line.filters",
  fields: {
    place: field.choice({
      label: "Ort",
      common: true,
      options: [
        { value: "a", label: "Regal A" },
        { value: "b", label: "Regal B" },
      ],
    }),
    state: field.choice({
      label: "Stand",
      common: true,
      options: [
        { value: "free", label: "Frei" },
        { value: "waits", label: "Wartet" },
      ],
    }),
  },
  sort: { options: { name: { label: "Name" } }, default: { field: "name", direction: "asc" } },
});

const Filters = (props: { set: boolean }) => (
  <FilterBar query={query} state={query.parse(props.set ? "place=b&state=free" : "").state} onChange={() => {}} results="214 Posten" />
);

const rows = Array.from({ length: 6 }, (_, index) => ({ key: `p-${index}`, name: `Posten ${index + 1}`, place: "Regal R1" }));

const Rows = () => (
  <Table
    label="Posten"
    rows={rows}
    rowKey={(row) => row.key}
    columns={[
      { title: "Posten", width: { min: 200, default: 320 }, cell: (row) => row.name },
      { title: "Ort", width: { min: 120, default: 160 }, cell: (row) => row.place },
    ]}
  />
);

const views = () => (
  <Tabs
    label="Ansichten"
    items={[
      { label: "Anstehend", icon: "inbox", count: 33, href: "#open" },
      { label: "Alle", count: 214, href: "#all", current: true },
    ]}
    links={[{ label: "Quelle", href: "#source", endIcon: "arrow-up-right" }]}
  />
);

const cases: Record<Case, () => unknown> = {
  head: () => (
    <Pane
      label="Posten"
      head={
        <Bar
          start={views()}
          end={
            <Button variant="primary" icon="plus">
              Posten
            </Button>
          }
        />
      }
      status={<Filters set />}
    >
      <Rows />
    </Pane>
  ),
  tabsHead: () => (
    <Pane label="Posten" head={views()} status={<Filters set />}>
      <Rows />
    </Pane>
  ),
  status: () => (
    <Pane label="Posten" status={<Filters set />}>
      <Rows />
    </Pane>
  ),
  record: () => (
    <Pane
      label="Margarete Lindqvist"
      head={<RecordHead avatar={{ name: "Margarete Lindqvist" }} name="Margarete Lindqvist" meta="Kunde 10511" tabs={views()} />}
      status={<Filters set />}
    >
      <Rows />
    </Pane>
  ),
  titled: () => (
    <Pane
      label="Werkstatt"
      head={
        <Bar
          start={
            <Inline>
              <Text type="lead">Werkstatt</Text>
              {views()}
            </Inline>
          }
        />
      }
    >
      <Text>Inhalt</Text>
    </Pane>
  ),
  statusRow: () => (
    <Pane label="Posten" status={<Filters set={false} />}>
      <Rows />
    </Pane>
  ),
};

const root = document.getElementById("root");
if (!root) throw new Error("tab-line: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>{cases[window.__k2TabLine ?? "head"]() as never}</Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
