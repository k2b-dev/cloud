import { render } from "solid-js/web";
import { Attention, Pane, Section, Text, Workspace } from "../src/v2";

// What needs a look right now on an overview of operations (Attention), as the approved gateway-ops mockup lists it
// under its figures: each a dot, a few words in the colour of its state, a quiet detail and a way to it.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("attention: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Übersicht">
        <Attention
          label="Braucht einen Blick"
          items={[
            { status: "bad", label: "1 App offline", detail: "Pulse seit 10:40", href: "#apps" },
            { status: "bad", label: "1 Lauf hängt", detail: "Suchindex seit 40 Min", href: "#runs" },
            { status: "warn", label: "14 Läufe fehlgeschlagen", detail: "Mail-Import 9, Backup 3, +2", href: "#failed" },
            { status: "warn", label: "12 Anfragen begrenzt", href: "#limits" },
            { status: "warn", label: "23 Log-Fehler", detail: "meist Chat", href: "#logs" },
          ]}
        />
        <Section title="Fehlerhafte Routen" count="5">
          <Text>/api/pulse/streams</Text>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
