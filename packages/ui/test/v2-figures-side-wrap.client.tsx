import { render } from "solid-js/web";
import { Figures, Pane, Workspace } from "../src/v2";

// A head of figures with three side figures that carry the longest values a side figure takes (#5551): a state with a
// number of five digits and a word and a quiet way after it, a state with a unit, and a number with a unit of two
// words. On the phone the three share the width in equal columns.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("figures-side-wrap: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Übersicht">
        <Figures
          value={192}
          label="Konten"
          meta="128 aus FreeIPA, 64 lokal"
          figures={[
            { label: "Anfragen", value: "12.480 warten", status: "warn", link: { label: "prüfen", href: "#anfragen" } },
            { label: "Abgleich", value: "1 Fehler", status: "bad", unit: "vor 18 Min" },
            { label: "Läufe", value: "3.482", unit: "von 4.000" },
          ]}
        />
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
