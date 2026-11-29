import { render } from "solid-js/web";
import { Facts, Pane, Section, Workspace } from "../src/v2";

// A record's facts in two sections (Facts fixedLabels): short labels in one, longer ones in the other; their values
// stand on one edge. The customer's wish is a quote (Fact quote).

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("facts-fixed: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Auftrag A-0418">
        <Section title="Angaben">
          <Facts
            fixedLabels
            items={[
              { label: "Kunde", value: "Campus-Café Nord" },
              { label: "Rad", value: "Lastenrad, Bremse vorne" },
              {
                label: "Wunsch",
                value: "„Bremsen hinten quietschen, Rücklicht flackert bei Regen. Bitte bis Montag, ich fahre damit zur Arbeit.“",
                quote: true,
              },
            ]}
          />
        </Section>
        <Section title="Eingaben">
          <Facts
            fixedLabels
            items={[
              { label: "Auftragsnummer", value: "A-0416" },
              { label: "Betrag", value: "264,90 €" },
            ]}
          />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
