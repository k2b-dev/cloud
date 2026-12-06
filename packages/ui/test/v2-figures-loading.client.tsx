import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Canvas, Figures, Pane, Section, Text, Workspace } from "../src/v2";

// Figures on their way (Figures loading): the server errors with their history, three figures (one with a link, one
// with a state) and a statement's own `Figures.List`, first with their values, then refreshing (`__k2SetLoading`), so a
// test sees that nothing moves; `__k2FiguresFresh` set before the script shows values not there yet (empty), each a
// short bar of its line, the quiet line too; `__k2Fill` then brings the values, and `__k2Change` newer ones: the
// value of a side figure that breaks into two lines on the phone (as #5551), a linked value longer than its column
// (it ends in "…", also while it is held under a bar) and a quiet line of several lines. The
// middle column of 320 px holds "1.248" in the test's fallback font; a longer word that cannot break is #5551's limit.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2SetLoading?: (loading: boolean) => void;
    __k2FiguresFresh?: boolean;
    __k2Fill?: () => void;
    __k2Change?: () => void;
    /** What the page's live regions said, recorded by the test. */
    __k2News?: string[];
  }
}

const fresh = window.__k2FiguresFresh === true;
const [loading, setLoading] = createSignal(fresh);
window.__k2SetLoading = setLoading;
// "" while not there yet, then the values, then newer ones
const [stage, setStage] = createSignal<"empty" | "filled" | "changed">(fresh ? "empty" : "filled");
window.__k2Fill = () => {
  setStage("filled");
  setLoading(false);
};
window.__k2Change = () => setStage("changed");
const value = (shown: string | number, newer: string | number = shown) =>
  stage() === "empty" ? "" : stage() === "changed" ? newer : shown;

const root = document.getElementById("root");
if (!root) throw new Error("figures-loading: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Übersicht">
        <Figures
          loading={loading()}
          value={value(311, "1.204")}
          href="#fehler"
          label="Serverfehler"
          meta={`${value("0,68 % von 45.530 Anfragen", "2,41 % von 49.980 Anfragen in den letzten 24 Stunden, davon 312 aus dem Abgleich mit FreeIPA")}`}
          trend={{
            values: [2, 3, 1, 2, 4, 9, 18, 26, 9, 4, 5, 7],
            label: "Serverfehler je Stunde",
            from: "Fr. 15:00",
            to: "jetzt",
            status: "bad",
          }}
          figures={[
            { label: "Apps online", value: value(10, 11), unit: "von 12" },
            { label: "Anfragen", value: value("3 neu", "1.248 warten"), status: "warn", link: { label: "prüfen", href: "#anfragen" } },
            { label: "Läufe", value: value("3.482", "3.519 von 12.480 geprüft"), href: "#laeufe" },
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
                { label: "Präfixe", value: value(13, 14), unit: "Tabelle v412" },
                { label: "Router", value: value("6 Tg.", "7 Tg."), unit: "seit 09:12" },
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
