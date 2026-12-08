import { Show } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, FilterBar, HeadSearch, Input, List, Pane, Path, Row, StatusRow, Tabs, Text, Workspace } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

// A pane's head and its toolbar as one block, the head's search as its symbol, and a row's time beside its deed, as the
// test sets them up:
// - `path`: a head with a path, a search, two ghost buttons with words and "+", above a toolbar (a StatusRow): two rows
//   close together without a line between them, one line under the block; one row where the pane is wide;
// - `filled`: `path` with words in the search from the address, as the server sends them;
// - `withEnd`: `path` whose search has a filter at its end, as Mail's: it keeps its field;
// - `nested`: `path` whose search holds a plain search in its end: that one is no head search;
// - `floats`: `path` whose main action is the floating button's twin (`Button floats`, #4373): on the phone it leaves
//   the head, the block and the head search stay;
// - `longPath`: `path` with seven places, which fold into "…" where the pane is narrow and stand whole where it is wide;
// - `actions`: a head of actions only (a search), above the same toolbar: one row on every width;
// - `state`: a head above a plain `Bar` that says the state of an open entry: no toolbar, so no block; it keeps its line;
// - `workspace`: a workspace head of actions only (a search) above a pane with a toolbar and no head of its own, the
//   case DR's #4470 moves into the pane's first row;
// - `rows`: a list whose rows of one line carry a time, a deed, or both: every row keeps one height;
// - `tabs`: a head with tabs and a search above the same toolbar: on the phone the block keeps the toolbar's row
//   under the tabs, and the pane's content starts under the block;
// - `filtersQuiet`: a head with tabs and a full end (a count, an order, three kinds, settings, "+ Neu") above a FilterBar
//   with nothing set: "+ Filter" stands in the head's own row on every width;
// - `filtersSet`: the same with two filters set: the filters take a row of their own under the head on every width,
//   and the head's tabs and end stay where `filtersQuiet` has them;
// - `pairQuiet`: a pane without a head whose status holds a FilterBar with nothing set and a StatusRow: "+ Filter" ends
//   the status row's row; `pairSet`: the same with two filters set, the statements in a row under it;
// - `pairHeadQuiet` and `pairHeadSet`: the same pair under a pane head of one action ("Aufbewahrung"): "+ Filter" stands
//   before it in the one row, the set statements in a row under it (#5792);
// - `emptyStart`: a workspace head whose start holds nothing in sight, beside a lone ×: a head of actions only;
// - `floatsOnly`: a workspace head whose one action is the floating button's twin: on the phone an empty row.
export type Kind =
  | "path"
  | "filled"
  | "withEnd"
  | "nested"
  | "floats"
  | "longPath"
  | "actions"
  | "state"
  | "workspace"
  | "rows"
  | "tabs"
  | "filtersQuiet"
  | "filtersSet"
  | "pairQuiet"
  | "pairSet"
  | "pairHeadQuiet"
  | "pairHeadSet"
  | "emptyStart"
  | "floatsOnly";

const query = defineListQuery({
  key: "head-block.filters",
  fields: {
    lagerort: field.choice({
      label: "Lagerort",
      common: true,
      options: [
        { value: "regal-a", label: "Regal A" },
        { value: "regal-b", label: "Regal B" },
      ],
    }),
    status: field.choice({
      label: "Bestellstatus",
      common: true,
      options: [
        { value: "vorraetig", label: "Vorrätig" },
        { value: "bestellt", label: "Bestellt" },
      ],
    }),
  },
  sort: { options: { name: { label: "Name" } }, default: { field: "name", direction: "asc" } },
});

/** The filters a page reads from its address: none, or a place and a state. */
const Filters = (props: { set: boolean }) => (
  <FilterBar
    query={query}
    state={query.parse(props.set ? "lagerort=regal-b&status=bestellt" : "").state}
    onChange={() => {}}
    results="8 Ersatzteile"
  />
);

const Status = () => (
  <StatusRow
    lead="13 Einträge"
    filters={
      <>
        <Button icon="plus">Filter</Button>
        <Button icon="arrows-sort">Name</Button>
      </>
    }
  />
);

const files = ["Angebote", "Aufmaß", "Fotos", "Budget 2027.xlsx", "Lieferplan.pdf", "Notizen.md"];

const Search = (props: { kind: Kind }) => (
  <HeadSearch
    label="Suchen"
    value={props.kind === "filled" ? "Angebot" : undefined}
    end={
      props.kind === "withEnd" ? (
        <Button variant="ghost" icon="filter" label="Filter der Suche" />
      ) : props.kind === "nested" ? (
        <Input type="search" label="Im Filter suchen" />
      ) : undefined
    }
  />
);

export const Fixture = (props: { kind: Kind }) => {
  const withPath = () => ["path", "filled", "withEnd", "nested", "floats", "longPath", "state"].includes(props.kind);
  const withFilters = () => props.kind === "filtersQuiet" || props.kind === "filtersSet";
  /** A FilterBar and a StatusRow in one status: under no head, or under a head of one action. */
  const pair = () =>
    props.kind === "pairQuiet" || props.kind === "pairSet"
      ? "plain"
      : props.kind === "pairHeadQuiet" || props.kind === "pairHeadSet"
        ? "head"
        : undefined;
  const places = () =>
    props.kind === "longPath"
      ? [
          { label: "Alle Ablagen", href: "#alle" },
          { label: "Werkstatt", href: "#werkstatt" },
          { label: "Lager Nord", href: "#lager" },
          { label: "Angebote", href: "#angebote" },
          { label: "Kunden 2027", href: "#kunden" },
          { label: "Ausschreibung", href: "#ausschreibung" },
          { label: "Lieferplan Frühjahr" },
        ]
      : [{ label: "Alle Ablagen", href: "#alle" }, { label: "Werkstatt" }];
  return (
    <LocaleProvider locale="de">
      <Workspace
        head={
          props.kind === "workspace" ? (
            <Bar end={<Search kind={props.kind} />} />
          ) : props.kind === "emptyStart" ? (
            <Bar start={<Show when={false}>Graph</Show>} end={<Button icon="x" label="Schließen" />} />
          ) : props.kind === "floatsOnly" ? (
            <Bar
              end={
                <Button variant="primary" floats icon="plus">
                  Neu
                </Button>
              }
            />
          ) : undefined
        }
      >
        <Pane
          label="Dateien"
          head={
            props.kind === "rows" || props.kind === "workspace" || pair() === "plain" ? undefined : pair() === "head" ? (
              <Bar end={<Button icon="history">Aufbewahrung</Button>} />
            ) : (
              <Bar
                start={
                  withPath() ? (
                    <Path label="Ort" items={places()} />
                  ) : props.kind === "tabs" || withFilters() ? (
                    <Tabs
                      label="Ansichten"
                      items={[
                        { label: "Alle", count: 42, current: true },
                        { label: "Fehlgeschlagen", count: 5 },
                      ]}
                    />
                  ) : undefined
                }
                end={
                  withFilters() ? (
                    <>
                      <Text>8 von 642</Text>
                      <Button variant="ghost" icon="arrows-sort">
                        Name
                      </Button>
                      <Button variant="ghost" icon="table" label="Tabelle" />
                      <Button variant="ghost" icon="layout-grid" label="Kacheln" />
                      <Button variant="ghost" icon="calendar" label="Kalender" />
                      <Button variant="ghost" icon="settings" label="Einstellen" />
                      <Button variant="primary" icon="plus">
                        Ersatzteil
                      </Button>
                    </>
                  ) : (
                    <>
                      <Search kind={props.kind} />
                      {withPath() && props.kind !== "state" ? (
                        <>
                          <Button variant="ghost" icon="share">
                            Teilen
                          </Button>
                          <Button variant="ghost" icon="download">
                            Laden
                          </Button>
                          {props.kind === "floats" ? (
                            <Button variant="primary" floats icon="plus">
                              Neu
                            </Button>
                          ) : (
                            <Button variant="ghost" icon="plus" label="Neu" />
                          )}
                        </>
                      ) : undefined}
                    </>
                  )
                }
              />
            )
          }
          status={
            props.kind === "rows" ? undefined : props.kind === "state" ? (
              <Bar start={<Text>3 Nachrichten · Wartet auf Antwort</Text>} />
            ) : withFilters() ? (
              <Filters set={props.kind === "filtersSet"} />
            ) : pair() ? (
              <>
                <Filters set={props.kind === "pairSet" || props.kind === "pairHeadSet"} />
                <StatusRow lead="3 Mails" loading={false} />
              </>
            ) : (
              <Status />
            )
          }
        >
          <List label="Einträge">
            {files.map((name, index) => (
              <Row
                icon="file"
                lines={[name]}
                time={index === 1 ? undefined : `heute, 0${index}:40`}
                action={index < 2 ? { label: "Wiederherstellen", icon: "arrow-back-up", onClick: () => {} } : undefined}
              />
            ))}
          </List>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
};
