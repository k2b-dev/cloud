import { render } from "solid-js/web";
import {
  Bar,
  Canvas,
  FilterBar,
  Inline,
  Input,
  List,
  Menu,
  Notice,
  Pane,
  Prose,
  Row,
  StatusRow,
  Table,
  Tabs,
  Text,
  Workspace,
} from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

// A pane whose head holds tabs and whose status is a bar of its own (src/v2/status-row-line.browser.test.ts), as the
// Grids trash draws it: a menu of tables and a count under the tabs, a hint, then the list. The toolbar draws no line
// under it. `#tabs`: a head without tabs and a status bar of tabs, which keeps the line under its tabs. `#flow`: a bar
// that stands first in the column right under the head (a run's state), which draws no line either. `#shares`: a status
// bar of its own above a table with a phone form (Files shares with links that end soon), no line on the phone either.
// `#notice`: a notice first under the head (an open bucket whose test failed): the head draws no line above its tint.
// `#above`: the same notice in `Pane above`, over the list; `#above-later`: a line of text stands before it there, so
// the head keeps its line. `#search`: the search of a list under the tabs, its filters in its own line; `#search-summary`:
// the same under a summary; `#search-width`: the same with a table that turns into rows below a width of its own.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const drafts = ["Angebot · Küche Lindqvist", "Entwurf · Haus Bergmann", "Nachtrag · Campus-Café Nord"];
const tabs = (label: string) => (
  <Tabs
    label={label}
    items={[
      { label: "Entwürfe", href: "#", current: true },
      { label: "Frist erreicht", href: "#frist" },
      { label: "Gelöschte Bases", href: "#bases" },
    ]}
  />
);

const query = defineListQuery({
  key: "shares",
  sort: { fixed: { field: "name", direction: "asc", label: "Name" } },
  search: { label: "Freigaben suchen" },
  fields: { kind: field.choice({ label: "Art", multiple: false, options: [{ value: "link", label: "Link" }] }) },
});

const root = document.getElementById("root");
if (!root) throw new Error("status-row-line: #root is missing");
render(
  () => (
    <Workspace>
      {location.hash === "#notice" ? (
        <Pane label="Kunde Hofmann" head={<Bar start={<Text type="body">Kunde Hofmann</Text>} />}>
          <Notice
            tone="bad"
            title="Test beim Schreiben fehlgeschlagen"
            actions={[{ label: "Erneut testen", icon: "refresh", onClick: () => {} }]}
          >
            vor 6 Min.
          </Notice>
          <List label="Verbindung">
            {drafts.map((name) => (
              <Row lines={[name]} />
            ))}
          </List>
        </Pane>
      ) : location.hash.startsWith("#above") ? (
        <Pane
          label="Kunden"
          head={<Bar start={<Text type="body">Kunden</Text>} />}
          above={
            <>
              {location.hash === "#above-later" && (
                <Prose>
                  <Text type="meta">Stand von heute</Text>
                </Prose>
              )}
              <Notice tone="bad">Summen konnten nicht geladen werden</Notice>
            </>
          }
        >
          <List label="Kunden">
            {drafts.map((name) => (
              <Row lines={[name]} />
            ))}
          </List>
        </Pane>
      ) : location.hash.startsWith("#search") ? (
        <Pane
          label="Freigaben"
          head={<Bar start={tabs("Freigaben")} />}
          status={
            <>
              {location.hash === "#search-summary" && <StatusRow lead="3 Freigaben" />}
              <FilterBar
                query={query}
                state={query.reset()}
                onChange={() => {}}
                search={<Input type="search" label="Freigaben suchen" value="" onInput={() => {}} />}
              />
            </>
          }
        >
          <Table
            label="Freigaben"
            rows={drafts}
            columns={[{ title: "Name", cell: (name: string) => name, ...(location.hash === "#search-width" && { width: { fixed: 600 } }) }]}
            phone={(name) => ({ lines: [name, "läuft am 8.12. ab"] })}
          />
        </Pane>
      ) : location.hash === "#shares" ? (
        <Pane
          label="Freigaben"
          head={<Bar start={tabs("Freigaben")} />}
          status={<Bar start={<Text tone="warn">2 Links laufen bald ab</Text>} />}
        >
          <Table
            label="Freigaben"
            rows={drafts}
            columns={[{ title: "Name", cell: (name: string) => name }]}
            phone={(name) => ({ lines: [name, "läuft am 8.12. ab"] })}
          />
        </Pane>
      ) : location.hash === "#flow" ? (
        <Pane label="Lauf" head={<Bar start={<Text type="lead">Rechnungslauf November</Text>} />}>
          <Bar
            start={
              <Inline>
                <Text tone="warn">Wartet</Text>
                <Text type="meta" muted>
                  seit 10:30 · 3 Versuche
                </Text>
              </Inline>
            }
          />
          <List label="Schritte">
            {drafts.map((name) => (
              <Row lines={[name]} />
            ))}
          </List>
        </Pane>
      ) : location.hash === "#tabs" ? (
        <Pane
          label="Prüfung"
          head={
            <Canvas label="Prüfung">
              <Text type="body">Darf die Version 4 live gehen?</Text>
            </Canvas>
          }
          status={<Bar start={tabs("Ansichten")} />}
        >
          <List label="Änderungen">
            {drafts.map((name) => (
              <Row lines={[name]} />
            ))}
          </List>
        </Pane>
      ) : (
        <Pane
          label="Papierkorb"
          head={<Bar start={tabs("Papierkorb")} />}
          status={
            <Bar
              start={
                <>
                  <Menu label="Tabelle" items={[{ label: "Rechnungen" }, { label: "Aufträge" }]}>
                    Rechnungen
                  </Menu>
                  <Text type="meta" muted>
                    12 Entwürfe
                  </Text>
                </>
              }
            />
          }
        >
          <Prose>
            <Text type="meta">Gelöschte Entwürfe lassen sich wiederherstellen.</Text>
          </Prose>
          <List label="Entwürfe">
            {drafts.map((name) => (
              <Row lines={[name, "Gelöscht am 30.11.2026"]} />
            ))}
          </List>
        </Pane>
      )}
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
