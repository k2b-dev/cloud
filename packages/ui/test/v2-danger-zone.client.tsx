import { render } from "solid-js/web";
import { DangerZone, Pane, Section, Workspace } from "../src/v2";

// The end of a space's settings (DangerZone): archiving and deleting, each with its sentence and its button; what was
// pressed lands on window for the test.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2DangerPressed?: string[];
  }
}

window.__k2DangerPressed = [];

const root = document.getElementById("root");
if (!root) throw new Error("danger-zone: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Einstellungen">
        <Section title="Gefahrenbereich">
          <DangerZone
            label="Gefahrenbereich"
            items={[
              {
                title: "Space archivieren",
                text: "Der Space wird für alle schreibgeschützt und verschwindet aus der Seitenleiste.",
                action: { label: "Archivieren", icon: "archive", onClick: () => window.__k2DangerPressed?.push("archive") },
              },
              {
                title: "Space löschen",
                text: "Löscht 41 offene und 318 erledigte Einträge, 12 Schlagwörter, 2 Vorlagen und jeden Kommentar. Das lässt sich nicht rückgängig machen.",
                action: { label: "Space löschen", icon: "trash", onClick: () => window.__k2DangerPressed?.push("delete") },
              },
            ]}
          />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
