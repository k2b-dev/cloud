import { createSignal } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import { Avatar, Bar, Chip, FilterBar, HeadSearch, List, ListOrder, Menu, Nav, Pane, Row, Tabs, Text, Workspace } from "../src/v2";
import { defineListQuery, field, type ListQueryStateOf } from "../src/v2/list-query";

// The head of a space's list, as Spaces shows it (W3, #4671): the views as tabs (the second one open), a search, the
// people, the space's own "…" and the primary "Neue Aufgabe", which opens a menu. Two cases in boxes of their own
// (`.case`): "list" alone, and "item" with an open item beside it, which leaves the list a narrow pane.

const people = ["Mira Albers", "Jonas Brandt", "Ute Claasen", "Pavel Dvořák", "Lena Eggers"].map((name) => ({ name }));

// the list's filters, none set: its scope ("offen") is a quiet required field, so the bar stands in the head's row
const query = defineListQuery({
  key: "tasks",
  fields: {
    status: field.choice({
      label: "Status",
      options: [
        { value: "open", label: "Offen" },
        { value: "done", label: "Erledigt" },
      ],
      multiple: false,
      required: "open",
      quiet: true,
      common: true,
    }),
    tag: field.choice({ label: "Tag", options: [{ value: "a", label: "Werkstatt" }], common: true }),
  },
  sort: { options: { due: { label: "Fällig" }, title: { label: "Titel" } }, default: { field: "due", direction: "asc" } },
  group: { day: { label: "Tag" } },
});

/** The quick filter: a chip that toggles (`toggle`), or a link that is on or off, as a filter set by its address. */
type Quick = "toggle" | "link-on" | "link-off";

const Filters = (props: { quick?: Quick }) => {
  const [state, setState] = createSignal<ListQueryStateOf<typeof query>>(query.parse("").state);
  const [overdue, setOverdue] = createSignal(false);
  return (
    <FilterBar
      query={query}
      state={state()}
      onChange={setState}
      results="41 offen"
      quick={
        props.quick === undefined ? undefined : props.quick === "toggle" ? (
          <Chip status="bad" pressed={overdue()} onClick={() => setOverdue(!overdue())}>
            2 überfällig
          </Chip>
        ) : (
          <Chip status="bad" href="#overdue" pressed={props.quick === "link-on"}>
            2 überfällig
          </Chip>
        )
      }
      end={<ListOrder query={query} state={state()} onChange={setState} />}
    />
  );
};

const Head = (props: { assignee?: boolean; open?: string }) => (
  <Bar
    start={
      <Tabs
        label="Ansichten"
        items={[
          { label: "Liste", icon: "list", href: "#list" },
          { label: props.open ?? "Tabelle", icon: "table", href: "#table", current: true },
          { label: "Kanban", icon: "layout-kanban", href: "#kanban" },
          { label: "Kalender", icon: "calendar", href: "#calendar" },
        ]}
      />
    }
    end={
      <>
        <HeadSearch label="Aufgaben suchen" />
        {/* a person in a button (as Mail's reader names whom a message is assigned to): a control, never hidden as people */}
        {props.assignee ? (
          <button type="button" class="k2-btn" data-variant="ghost" data-icon-only="" aria-label="Zugewiesen: Mira Albers">
            <Avatar name="Mira Albers" />
          </button>
        ) : undefined}
        <Avatar.Stack people={people} max={4} label="Mitglieder" />
        <Menu label="Space-Menü" items={[{ label: "Umbenennen", icon: "pencil", onClick: () => {} }]} />
        <Menu variant="primary" icon="plus" floats items={[{ label: "Aufgabe", icon: "checkbox", onClick: () => {} }]}>
          Neue Aufgabe
        </Menu>
      </>
    }
  />
);

// Heads that the rules for a quiet toolbar with a quick filter leave as they are (RV5921b): a notes list (two views, no
// end, a quiet toolbar without a quick filter, as Notebooks shows it), a head of one view with people and no toolbar,
// and the space's head with a person in a button.
const notesHead = () => (
  <Bar
    start={
      <Tabs
        label="Ansichten"
        items={[
          { label: "Alle", icon: "notes", href: "#all" },
          { label: "Angeheftet", icon: "pin", href: "#pinned", current: true },
        ]}
      />
    }
  />
);
const peopleHead = () => (
  <Bar
    start={<Tabs label="Ansichten" items={[{ label: "Übersicht", icon: "list", href: "#overview", current: true }]} />}
    end={<Avatar.Stack people={people} max={4} label="Mitglieder" />}
  />
);

type Kind = "space" | "notes" | "people" | "assignee";

/** One case: the list alone or beside an item; `open`: the open tab's words ("Tabelle" by default). */
export const Case = (props: { item: boolean; quick?: Quick; kind?: Kind; open?: string }) => (
  <Workspace
    detail={props.item ? true : undefined}
    sidebar={<Nav title="Spaces" icon="layout-kanban" groups={[{ items: [{ label: "Werkstatt", icon: "tool", current: true }] }]} />}
  >
    <Pane.Split>
      <Pane
        label="Aufgaben"
        head={
          props.kind === "notes" ? (
            notesHead()
          ) : props.kind === "people" ? (
            peopleHead()
          ) : (
            <Head assignee={props.kind === "assignee"} open={props.open} />
          )
        }
        status={props.kind === "people" ? undefined : <Filters quick={props.kind === "notes" ? undefined : (props.quick ?? "toggle")} />}
      >
        <List label="Aufgaben">
          <Row icon="circle" lines={["Hof fegen", "Fällig Montag"]} href="#a" current={props.item} />
          <Row icon="circle" lines={["Lieferung prüfen", "Fällig Freitag"]} href="#b" />
        </List>
      </Pane>
      {props.item ? (
        <Pane detail label="Hof fegen" head={<Bar start={<Text type="lead">Hof fegen</Text>} />}>
          <Text>Der Hof vor der Werkstatt.</Text>
        </Pane>
      ) : undefined}
    </Pane.Split>
  </Workspace>
);

export function Fixture() {
  return (
    <LocaleProvider locale="de">
      <div class="case" data-case="list">
        <Case item={false} />
      </div>
      <div class="case" data-case="item">
        <Case item />
      </div>
      {/* the quick filter as a link, on and off, beside an item (at 1024 px an entry of the head's "…") */}
      <div class="case" data-case="link-on">
        <Case item quick="link-on" />
      </div>
      <div class="case" data-case="link-off">
        <Case item quick="link-off" />
      </div>
      <div class="case" data-case="notes">
        <Case item kind="notes" />
      </div>
      <div class="case" data-case="people">
        <Case item kind="people" />
      </div>
      <div class="case" data-case="assignee">
        <Case item kind="assignee" />
      </div>
    </LocaleProvider>
  );
}
