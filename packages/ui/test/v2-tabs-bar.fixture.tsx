import { Bar, Button, Menu, Pane, Tabs, Text, Workspace } from "../src/v2";

// A record's head as a real `Bar` (src/v2/tabs-bar.browser.test.ts): its views, among them a menu tab "Weitere" with a
// count, then behind one quiet line the links "Kunde" and "Quelle", and at the end a deed and a menu. Made on the server
// and hydrated in the browser, or rendered in the browser alone.

const away = "öffnet eine andere Seite";

export const Fixture = () => (
  <Workspace>
    <Pane
      label="Auftrag 2026-114"
      head={
        <Bar
          start={
            <Tabs
              label="Ansichten des Auftrags"
              items={[
                { label: "Übersicht", current: true, href: "#uebersicht" },
                { label: "Verlauf", count: 12, href: "#verlauf" },
                { label: "Notizen", href: "#notizen" },
                {
                  label: "Weitere",
                  count: "+2",
                  menu: [
                    { label: "Anhänge", href: "#anhaenge" },
                    { label: "Archiv", href: "#archiv" },
                  ],
                },
              ]}
              links={[
                { label: "Kunde", href: "#kunde", endIcon: "arrow-up-right", iconLabel: away },
                { label: "Quelle", href: "#quelle", endIcon: "arrow-up-right", iconLabel: away },
              ]}
            />
          }
          end={
            <>
              <Button>Bearbeiten</Button>
              <Menu label="Weitere Aktionen" items={[{ label: "Kopieren", onClick: () => {} }]} />
            </>
          }
        />
      }
    >
      <Text>Rechnung versenden an Bäckerei Roth.</Text>
    </Pane>
  </Workspace>
);
