import { LocaleProvider } from "../src/intl/locale";
import { Avatar, Bar, HeadSearch, List, Menu, Nav, Pane, Row, Tabs, Text, Workspace } from "../src/v2";

// The head of a space's list, as Spaces shows it (W3, #4671): the views as tabs (the second one open), a search, the
// people, the space's own "…" and the primary "Neue Aufgabe", which opens a menu. Two cases in boxes of their own
// (`.case`): "list" alone, and "item" with an open item beside it, which leaves the list a narrow pane.

const people = ["Mira Albers", "Jonas Brandt", "Ute Claasen", "Pavel Dvořák", "Lena Eggers"].map((name) => ({ name }));

const Head = () => (
  <Bar
    start={
      <Tabs
        label="Ansichten"
        items={[
          { label: "Liste", icon: "list", href: "#list" },
          { label: "Tabelle", icon: "table", href: "#table", current: true },
          { label: "Kanban", icon: "layout-kanban", href: "#kanban" },
          { label: "Kalender", icon: "calendar", href: "#calendar" },
        ]}
      />
    }
    end={
      <>
        <HeadSearch label="Aufgaben suchen" />
        <Avatar.Stack people={people} max={4} label="Mitglieder" />
        <Menu label="Space-Menü" items={[{ label: "Umbenennen", icon: "pencil", onClick: () => {} }]} />
        <Menu variant="primary" icon="plus" floats items={[{ label: "Aufgabe", icon: "checkbox", onClick: () => {} }]}>
          Neue Aufgabe
        </Menu>
      </>
    }
  />
);

const Case = (props: { item: boolean }) => (
  <Workspace
    detail={props.item ? true : undefined}
    sidebar={<Nav title="Spaces" icon="layout-kanban" groups={[{ items: [{ label: "Werkstatt", icon: "tool", current: true }] }]} />}
  >
    <Pane.Split>
      <Pane label="Aufgaben" head={<Head />}>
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
    </LocaleProvider>
  );
}
