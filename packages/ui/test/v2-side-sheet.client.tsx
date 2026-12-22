import { hydrate, render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, Facts, List, Nav, Pane, Row, Section, Text, Workspace } from "../src/v2";
import { SideForm } from "./v2-side-sheet.fixture";

// A list beside its context column (`Pane side={{ from: 1340 }}`, 360 px by default) whose status row holds a
// `Button opensSide`, in a workspace with a sidebar beside a host's rail (src/v2/side-sheet.browser.test.ts, #6194).

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("side-sheet: #root is missing");

const ids = Array.from({ length: 40 }, (_, index) => index);

function ListPage() {
  return (
    <Workspace
      sidebar={<Nav title="Belege" icon="file" groups={[{ items: [{ icon: "file", label: "Eingang", href: "#", current: true }] }]} />}
      head={<Bar start={<Text type="lead">Eingang</Text>} end={<Button variant="primary">Neuer Beleg</Button>} />}
    >
      <Pane.Split>
        <Pane
          label="Belege"
          status={
            <Bar
              start={<Text muted>40 Belege</Text>}
              end={
                <Button icon="layout-sidebar-right" opensSide>
                  Auswertungen
                </Button>
              }
            />
          }
        >
          <List label="Belege">
            {ids.map((id) => (
              <Row lines={[`Beleg ${id + 1}`, `${id + 3},40 € · Do., 17. Dez.`]} />
            ))}
          </List>
        </Pane>
        <Pane side={{ from: 1340 }} label="Auswertungen" width={{ min: 300, default: 360 }}>
          <Section title="Dezember">
            <Facts
              items={[
                { label: "Offen", value: "4.210,00 €" },
                { label: "Bezahlt", value: "12.880,40 €" },
              ]}
            />
          </Section>
          <Section title="Zuletzt bezahlt">
            {ids.slice(0, 8).map((id) => (
              <Row lines={[`Beleg ${id + 1}`, "Ada Renz · gestern"]} />
            ))}
          </Section>
        </Pane>
      </Pane.Split>
    </Workspace>
  );
}
if (root.hasChildNodes())
  hydrate(
    () => (
      <LocaleProvider locale="de">
        <SideForm />
      </LocaleProvider>
    ),
    root,
  );
else render(ListPage, root);
window.__k2Mounted = true;
