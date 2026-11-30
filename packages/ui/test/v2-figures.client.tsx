import { render } from "solid-js/web";
import { Canvas, Figures, Pane, Section, Text, Workspace } from "../src/v2";

// The head of two pages that answer a question with a number (Figures): the server errors of the last 24 hours with
// their history per hour and three figures beside them, the last for wide panes only (gateway-ops), and the accounts
// of a place with a state and a way to the waiting requests (Accounts), each above a section, in one column as wide as
// the window. Under them a statement a ported screen draws itself in a Canvas, with only its figures from
// `Figures.List` at the end of its row.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const hours = [2, 3, 1, 2, 3, 2, 1, 1, 1, 2, 4, 9, 18, 26, 9, 4, 5, 7, 8, 11, 6, 4];

const root = document.getElementById("root");
if (!root) throw new Error("figures: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Übersicht">
        <Figures
          value={311}
          label="Serverfehler"
          meta="0,68 % von 45.530 Anfragen"
          trend={{
            values: hours,
            label: "Serverfehler je Stunde",
            from: "Fr. 15:00",
            to: "jetzt",
            status: "bad",
          }}
          figures={[
            { label: "Apps online", value: 10, unit: "von 12" },
            { label: "Läufe", value: "3.482", unit: "p95 4,2 s" },
            { label: "Logeinträge", value: "9.120", unit: "24h", wide: true },
          ]}
        />
        <Section title="Fehlerhafte Routen" count="5">
          <Text>/api/pulse/streams</Text>
        </Section>
        <Figures
          value={192}
          label="Konten"
          meta="128 aus FreeIPA, 64 lokal"
          tone="app"
          figures={[
            { label: "Anfragen", value: "3 warten", status: "warn", link: { label: "prüfen", href: "#anfragen" } },
            { label: "FreeIPA-Abgleich", value: "1 Fehler", status: "bad", unit: "vor 18 Min" },
          ]}
        />
        <Section title="Dein Konto">
          <Text>Jana Berger</Text>
        </Section>
        <Canvas label="Routen">
          <div style={{ display: "flex", "align-items": "center", gap: "32px", padding: "18px 24px 14px" }}>
            <span style={{ font: "var(--k2-t-figure)" }}>45.530</span>
            <Figures.List
              label="Kennzahlen der Routen"
              figures={[
                { label: "Anfragen", value: "45.530", unit: "24h", wide: true },
                { label: "Präfixe", value: 13, unit: "Tabelle v412" },
                { label: "Router", value: "6 Tg.", unit: "seit 09:12" },
              ]}
            />
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
