import { render } from "solid-js/web";
import { Button, Facts, List, Menu, Pane, RecordHead, Row, Section, Workspace } from "../src/v2";

// The page of src/v2/record-head-floats.browser.test.ts: an open record whose main deed floats (`Button floats`).
// `fab`: the workspace repeats it as its floating button (a consignment, "Auf dem iPad unterschreiben"); `none`: the
// workspace has no floating button (an open group, "Mitglied"). `__floatsScrolls`: the head scrolls away into its line,
// at its way back's end on the phone.
declare global {
  interface Window {
    __k2Mounted?: boolean;
    __floatsCase: "fab" | "none";
    __floatsScrolls?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("record-head-floats: #root is missing");
const fab = window.__floatsCase === "fab";
const deed = fab ? "Auf dem iPad unterschreiben" : "Mitglied";
render(
  () => (
    <Workspace primary={fab ? { label: deed, icon: "signature" } : undefined}>
      <Pane
        label="Einlieferung"
        headScrolls={window.__floatsScrolls}
        back={window.__floatsScrolls ? { label: "Einlieferungen", href: "#einlieferungen" } : undefined}
        head={
          <RecordHead
            mark={{ icon: fab ? "package" : "users" }}
            name={fab ? "EL-2612-0042" : "Vertrieb"}
            kinds={[fab ? "Entwurf" : "Core"]}
            meta={fab ? "Einlieferung von Helga Sommer · 12 Artikel" : "Gruppe · 12 Mitglieder"}
            actions={
              <>
                <Button icon="pencil">Bearbeiten</Button>
                <Button variant="primary" icon={fab ? "signature" : "plus"} floats>
                  {deed}
                </Button>
                <Menu
                  label="Weitere Aktionen"
                  items={[
                    { label: "Vorschau als PDF", icon: "file-download" },
                    { label: "Entwurf löschen", icon: "trash" },
                  ]}
                />
              </>
            }
          />
        }
      >
        <Section title="Angaben">
          <Facts
            items={[
              { label: "Kundin", value: "Helga Sommer" },
              { label: "Angekommen", value: "Di., 1. Dez." },
            ]}
          />
        </Section>
        <Section title="Artikel" count={40}>
          <List label="Artikel">
            {Array.from({ length: 40 }, (_, index) => (
              <Row lines={[`Artikel ${index + 1}`, "Schätzpreis 120,00 €"]} />
            ))}
          </List>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
