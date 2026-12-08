import { render } from "solid-js/web";
import { Pane, Section, Steps, Workspace } from "../src/v2";

// The steps of a failed run of a workflow (Steps vertical): two done with their time, one failed with its reason and
// time, one skipped after it; and a running run across a section's width (the way across, as a delivery's).

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("steps-run: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Lauf">
        <Section title="Schritte" count="2 von 4">
          <Steps
            label="Schritte des Laufs"
            vertical
            items={[
              { label: "Auftrag A-0416 gelesen", meta: "0,1 s", state: "done" },
              { label: "Kunde Campus-Café Nord gefunden", meta: "0,2 s", state: "done" },
              { label: "Rechnung erzeugen: Pflichtfeld „Steuernummer“ ist leer", meta: "2,3 s · Vorlage Rechnung", state: "failed" },
              { label: "E-Mail an den Kunden nicht gesendet", state: "skipped" },
            ]}
          />
        </Section>
        <Section title="Läuft gerade">
          <Steps
            label="Schritte des laufenden Laufs"
            items={[
              { label: "Gelesen", meta: "0,1 s", state: "done" },
              { label: "Rechnung", state: "now" },
              { label: "E-Mail", state: "next" },
            ]}
          />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
