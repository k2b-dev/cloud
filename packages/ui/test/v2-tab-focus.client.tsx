import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, Inline, Pane, Section, Tabs, Text, Workspace } from "../src/v2";

// Tabs wherever they stand (src/v2/tab-focus.browser.test.ts): in the head of a page, in a record's head beside
// buttons and with links after the views, as the head of a pane, in a status row, in a section, among other parts of a
// line and on a coloured ground.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const items = [
  { label: "Übersicht", current: true, href: "#uebersicht" },
  { label: "Verlauf", count: 12, href: "#verlauf" },
  { label: "Notizen", icon: "note", href: "#notizen" },
];
const links = [
  { label: "Kunde", href: "#kunde", endIcon: "arrow-up-right", iconLabel: "öffnet eine andere Seite" },
  { label: "Quelle", href: "#quelle", endIcon: "arrow-up-right", iconLabel: "öffnet eine andere Seite" },
];

const root = document.getElementById("root");
if (!root) throw new Error("tab focus: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace head={<Bar start={<Tabs label="Seite" items={items} />} end={<Button>Neu</Button>} />}>
        <Pane
          label="Auftrag"
          head={<Bar start={<Tabs label="Auftrag" items={items} links={links} />} end={<Button>Bearbeiten</Button>} />}
          status={<Tabs label="Bereiche" items={items} />}
        >
          <Section title="Ansicht">
            <div style={{ padding: "0 20px" }}>
              <Tabs label="Ansicht" items={items} links={links} />
            </div>
          </Section>
          <Section title="Zeile">
            <Inline>
              <Text>Zeigen</Text>
              <Tabs label="Zeile" items={items} />
            </Inline>
          </Section>
          <Section title="Farbe">
            <div id="ground" style={{ padding: "0 20px", background: "#dbeafe" }}>
              <Tabs label="Farbe" items={items} />
            </div>
          </Section>
          <Section title="Schaltfläche">
            <Button>Vergleich</Button>
          </Section>
        </Pane>
        <Pane label="Kunde" head={<Tabs label="Kunde" items={items} />}>
          <Text>Bäckerei Roth</Text>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
