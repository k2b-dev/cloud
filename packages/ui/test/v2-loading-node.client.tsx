import { createSignal, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { Cells, Facts, Pane, Section, Workspace } from "../src/v2";

// Values that are DOM nodes made once, such as a link a screen builds before it hands it over (#5710): Facts and
// Cells.Cell switch `loading` on and off while each node stays the same object. An amount in Facts and in a Cell
// changes while it loads: a node made once, a text, 0, null and undefined (`__k2Amount`).

export type AmountKind = "node" | "text" | "zero" | "null" | "undefined";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2NodeLoading?: (on: boolean) => void;
    __k2Amount?: (kind: AmountKind) => void;
    /** The amount's nodes, to tell that the page shows these very objects again. */
    __k2AmountNodes?: Node[];
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("loading-node: #root is missing");
render(() => {
  const [loading, setLoading] = createSignal(false);
  window.__k2NodeLoading = setLoading;
  // each value is one node, made here once and read by the component as often as it likes
  const customer = <a href="#kunde">Anna Roth</a>;
  const open = <a href="#offen">3 Rechnungen</a>;
  const due = <span>seit 12 Tagen</span>;
  const [kind, setKind] = createSignal<AmountKind>("node");
  window.__k2Amount = setKind;
  const amountFact = <a href="#betrag-fakt">1.240 €</a>;
  const amountCell = <a href="#betrag-zelle">1.240 €</a>;
  window.__k2AmountNodes = [amountFact as Node, amountCell as Node];
  const amount = (node: JSX.Element): JSX.Element => ({ node, text: "980 €", zero: 0, null: null, undefined })[kind()];
  // one item whose value follows the amount, so Facts keeps its row while the value changes
  const amountItems = [
    {
      label: "Betrag",
      get value() {
        return amount(amountFact);
      },
    },
  ];
  return (
    <Workspace>
      <Pane label="Kunde">
        <Section title="Stammdaten">
          <Facts
            loading={loading()}
            items={[
              { label: "Kunde", value: customer },
              { label: "Ort", value: "Freiburg" },
            ]}
          />
        </Section>
        <Section title="Offen">
          <Cells>
            <Cells.Cell icon="receipt" label="Offen" value={open} meta={due} loading={loading()} />
            <Cells.Cell icon="check" label="Erledigt" value="12" loading={loading()} />
          </Cells>
        </Section>
        <Section title="Betrag">
          <div id="betrag-fakten">
            <Facts loading={loading()} items={amountItems} />
          </div>
          <div id="betrag-zelle">
            <Cells>
              <Cells.Cell icon="receipt" label="Betrag" value={amount(amountCell)} loading={loading()} />
            </Cells>
          </div>
        </Section>
      </Pane>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
