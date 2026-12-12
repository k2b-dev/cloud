import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Facts, Pane, Section, Workspace } from "../src/v2";

// Calculations that end in a sum (Facts total): a plain one, one with the label column of a record, one with long
// labels and a long amount, and one whose rows carry their sign (Fact sign), one row without.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2TotalLoading?: (on: boolean) => void;
    __k2TotalSum?: (sum: string) => void;
    /** the amount of the signed row "Gutschrift" */
    __k2TotalCredit?: (amount: string) => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("facts-total: #root is missing");
render(() => {
  const [loading, setLoading] = createSignal(false);
  const [sum, setSum] = createSignal("315,23 €");
  const [credit, setCredit] = createSignal("100,00 €");
  window.__k2TotalCredit = setCredit;
  window.__k2TotalLoading = setLoading;
  window.__k2TotalSum = setSum;
  return (
    <Workspace>
      <Pane label="Rechnung RE-2611-0038">
        <Section title="Betrag">
          <Facts
            loading={loading()}
            items={[
              { label: "Netto", value: "264,90 €" },
              { label: "USt 19 %", value: "50,33 €" },
            ]}
            total={{ label: "Brutto", value: sum() }}
          />
        </Section>
        <Section title="Zahlung">
          <Facts
            fixedLabels
            items={[
              { label: "Brutto", value: "315,23 €" },
              { label: "Bezahlt", value: "−100,00 €" },
            ]}
            total={{ label: "Offen", value: "215,23 €" }}
          />
        </Section>
        <Section title="Auftrag">
          <Facts
            items={[
              { label: "Umsatzsteuer auf Ersatzteile und Verschleißteile", value: "1.204.318,77 €" },
              { label: "Anfahrt", value: "0,00 €" },
            ]}
            total={{ label: "Gesamtbetrag des Auftrags", value: "1.204.318,77 €" }}
          />
        </Section>
        <Section title="Zahlung zuordnen">
          <Facts
            loading={loading()}
            items={[
              { label: "Rechnungsbetrag", value: "1.190,00 €" },
              { label: "Skonto 2 %", value: "23,80 €", sign: "−" },
              { label: "Gutschrift", value: credit(), sign: "−" },
              { label: "Bankgebühr", value: "4,90 €", sign: "+" },
            ]}
            total={{ label: "Zu zahlen", value: "1.071,10 €" }}
          />
        </Section>
      </Pane>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
