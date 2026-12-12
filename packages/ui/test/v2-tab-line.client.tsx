import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import {
  Avatar,
  Bar,
  Button,
  Chip,
  FilterBar,
  HeadSearch,
  Icon,
  Inline,
  Menu,
  menuKeys,
  Pane,
  RecordHead,
  StatusRow,
  Table,
  Tabs,
  Text,
  Workspace,
} from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

// Every bar of tabs and every row of filters, as `tab-line.browser.test.ts` measures them (`window.__k2TabLine` names
// the case): the words of a tab stand 9 px over its line, its name and count on one baseline, and everything else in a
// head row with tabs stands on their line; a FilterBar in a row of its own has as much room above its first control as
// at its start.
// - `head`: tabs in a pane's head bar with a deed, the filters set under them in the head's block;
// - `tabsHead`: the tabs as the pane's head, the filters set in a row of their own;
// - `status`: no head, the filters set as the pane's first row;
// - `record`: a record's own head with its tabs, the filters set in a row of their own;
// - `titled`: a head that names its page beside its views in an `Inline`, a link behind their line;
// - `space`: a Space's head (W3): its symbol, its name and its views side by side in the start, a search, a face, deeds
//   with words, a menu with words, the "…" and the main action at the end;
// - `live`: a table's head (Grids): views with counts, a quiet FilterBar in the head's row, a deed with words, one with
//   a symbol and the main action; `window.__k2TabLineSet` switches a selection, a filter, loading and a count;
// - `selecting`: `live` with rows selected: the selection's bar in the head's row;
// - `stated` and `statedLink`: views above a StatusRow with every kind of words it takes (the lead, a state's sign, a
//   chip, figures, keys, a box that selects all, a filter with words), which joins the head's row from 1080 px; the
//   second with its lead as a link;
// - `statusRow`: no head, a quiet FilterBar with a count at its end: the list's status row (52 px);
// - `split`: `live` beside the room a workspace keeps for its detail: a wide window, a pane narrower than 1024 px;
//   `splitBare` the same head without an end (its tabs and the toolbar only); `splitQuick` with a quick filter (a `Chip`).
export type Case =
  | "head"
  | "tabsHead"
  | "status"
  | "record"
  | "titled"
  | "space"
  | "live"
  | "selecting"
  | "stated"
  | "statedLink"
  | "statusRow"
  | "split"
  | "splitBare"
  | "splitQuick";

/** What the `live` case switches. */
export type LiveState = { selecting: boolean; filtered: boolean; loading: boolean; count: number };

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2TabLine?: Case;
    __k2TabLineSet?: (next: Partial<LiveState>) => void;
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

const Filters = (props: { set: boolean; quick?: boolean }) => (
  <FilterBar
    query={query}
    state={query.parse(props.set ? "place=b&state=free" : "").state}
    onChange={() => {}}
    results="214 Posten"
    quick={
      props.quick ? (
        <Chip status="bad" pressed={false} onClick={() => {}}>
          3 fehlen
        </Chip>
      ) : undefined
    }
  />
);

const rows = Array.from({ length: 6 }, (_, index) => ({ key: `p-${index}`, name: `Posten ${index + 1}`, place: "Regal R1" }));

const Rows = (props: { loading?: boolean }) => (
  <Table
    label="Posten"
    rows={props.loading ? [] : rows}
    loading={props.loading}
    rowKey={(row) => row.key}
    columns={[
      { title: "Posten", width: { min: 200, default: 320 }, cell: (row) => row.name },
      { title: "Ort", width: { min: 120, default: 160 }, cell: (row) => row.place },
    ]}
  />
);

const views = (count = 214) => (
  <Tabs
    label="Ansichten"
    items={[
      { label: "Anstehend", icon: "inbox", count: 33, href: "#open" },
      { label: "Alle", count, href: "#all", current: true },
    ]}
    links={[{ label: "Quelle", href: "#source", endIcon: "arrow-up-right" }]}
  />
);

const Live = (props: { selecting?: boolean; bare?: boolean; quick?: boolean }) => {
  const [live, setLive] = createSignal<LiveState>({ selecting: props.selecting === true, filtered: false, loading: false, count: 9 });
  window.__k2TabLineSet = (next) => setLive((now) => ({ ...now, ...next }));
  return (
    <Pane
      label="Posten"
      head={
        <Bar
          start={views(live().count)}
          end={
            props.bare ? undefined : (
              <>
                <Button variant="ghost" icon="share">
                  Teilen
                </Button>
                <Button variant="ghost" icon="settings" label="Einstellen" />
                <Button variant="primary" icon="plus">
                  Posten
                </Button>
              </>
            )
          }
        />
      }
      status={
        live().selecting ? (
          <StatusRow
            lead=""
            select={{ label: "Alle auswählen", checked: "mixed" }}
            selection={{
              count: "3 ausgewählt",
              actions: [{ label: "Teilen", icon: "share" }],
              clear: { label: "Auswahl aufheben", onClick: () => {} },
            }}
          />
        ) : (
          <Filters set={live().filtered} quick={props.quick} />
        )
      }
    >
      <Rows loading={live().loading} />
    </Pane>
  );
};

const periods = [
  { label: "Monat", value: "Monat" },
  { label: "Woche", value: "Woche" },
  { label: "Quartal", value: "Quartal" },
];

const Stated = (props: { link?: boolean }) => (
  <Pane
    label="Posten"
    head={
      <Bar
        start={views()}
        end={
          <>
            {/* a menu named by its value, which reserves the room of every value (a grid of them) */}
            <Menu
              name="Zeitraum"
              values={periods.map((period) => period.value)}
              items={[{ title: "Zeitraum", choice: "Monat", onChoose: () => {}, items: periods }]}
            >
              Monat
            </Menu>
            <Button variant="primary" icon="plus">
              Posten
            </Button>
          </>
        }
      />
    }
    status={
      <StatusRow
        lead="214 Posten"
        href={props.link ? "#posten" : undefined}
        status={props.link ? undefined : "warn"}
        loading={false}
        select={{ label: "Alle auswählen", checked: false }}
        marks={<Chip status="bad">1 ohne Ort</Chip>}
        facts={[
          { value: 12, after: "offen", href: "#offen" },
          { before: "Summe", value: "4.210 €" },
        ]}
        shortcuts={[{ keys: [menuKeys("arrowup"), menuKeys("arrowdown")], label: "Wählen" }]}
        filters={
          <Button variant="ghost" icon="map-pin">
            Ort
          </Button>
        }
      />
    }
  >
    <Rows />
  </Pane>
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
              <Text weight="strong">Werkstatt</Text>
              {views()}
            </Inline>
          }
        />
      }
    >
      <Text>Inhalt</Text>
    </Pane>
  ),
  space: () => (
    <Pane
      label="Werkstatt"
      head={
        <Bar
          start={
            <>
              <Icon name="layout-kanban" tone="app" />
              <Text weight="strong">Werkstatt</Text>
              {views()}
            </>
          }
          end={
            <>
              <HeadSearch label="Aufgaben durchsuchen" />
              <Avatar name="Ada Lovelace" />
              <Button variant="ghost" icon="share">
                Teilen
              </Button>
              <Menu icon="adjustments-horizontal" items={[{ label: "Kompakt" }, { label: "Bequem" }]}>
                Ansicht
              </Menu>
              <Menu label="Space-Menü" items={[{ label: "Mitglieder", icon: "users" }]} />
              <Button variant="primary" icon="plus">
                Aufgabe
              </Button>
            </>
          }
        />
      }
    >
      <Text>Inhalt</Text>
    </Pane>
  ),
  live: () => <Live />,
  selecting: () => <Live selecting />,
  stated: () => <Stated />,
  statedLink: () => <Stated link />,
  statusRow: () => (
    <Pane label="Posten" status={<Filters set={false} />}>
      <Rows />
    </Pane>
  ),
  split: () => (
    <Pane.Split>
      <Live />
    </Pane.Split>
  ),
  splitBare: () => (
    <Pane.Split>
      <Live bare />
    </Pane.Split>
  ),
  splitQuick: () => (
    <Pane.Split>
      <Live quick />
    </Pane.Split>
  ),
};

const root = document.getElementById("root");
if (!root) throw new Error("tab-line: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace detail={window.__k2TabLine?.startsWith("split") ? true : undefined}>
        {cases[window.__k2TabLine ?? "head"]() as never}
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
