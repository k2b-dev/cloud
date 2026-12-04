import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Canvas, Figures, Pane, Section, Text, Workspace } from "../src/v2";

// Figures on their way (Figures loading): the server errors with their history, three figures (one with a link, one
// with a state) and a statement's own `Figures.List`, first with their values, then refreshing (`__k2SetLoading`), so a
// test sees that nothing moves; `__k2FiguresFresh` set before the script shows values not there yet (empty), each a
// short bar of its line.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2SetLoading?: (loading: boolean) => void;
    __k2FiguresFresh?: boolean;
  }
}

const fresh = window.__k2FiguresFresh === true;
const [loading, setLoading] = createSignal(fresh);
window.__k2SetLoading = setLoading;
const value = (shown: string | number) => (fresh ? "" : shown);

const root = document.getElementById("root");
if (!root) throw new Error("figures-loading: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Übersicht">
        <Figures
          loading={loading()}
          value={value(311)}
          href="#fehler"
          label="Serverfehler"
          meta="0,68 % von 45.530 Anfragen"
          trend={{
            values: [2, 3, 1, 2, 4, 9, 18, 26, 9, 4, 5, 7],
            label: "Serverfehler je Stunde",
            from: "Fr. 15:00",
            to: "jetzt",
            status: "bad",
          }}
          figures={[
            { label: "Apps online", value: value(10), unit: "von 12" },
            { label: "Anfragen", value: value("3 neu"), status: "warn", link: { label: "prüfen", href: "#anfragen" } },
            { label: "Läufe", value: value("3.482"), href: "#laeufe" },
          ]}
        />
        <Section title="Fehlerhafte Routen" count="5">
          <Text>/api/pulse/streams</Text>
        </Section>
        <Canvas label="Routen">
          <div style={{ display: "flex", "align-items": "center", gap: "32px", padding: "18px 24px 14px" }}>
            <span style={{ font: "var(--k2-t-figure)" }}>45.530</span>
            <Figures.List
              loading={loading()}
              label="Kennzahlen der Routen"
              figures={[
                { label: "Präfixe", value: value(13), unit: "Tabelle v412" },
                { label: "Router", value: value("6 Tg."), unit: "seit 09:12" },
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
