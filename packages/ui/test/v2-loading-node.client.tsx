import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Cells, Facts, Pane, Section, Workspace } from "../src/v2";

// Values that are DOM nodes made once, such as a link a screen builds before it hands it over (#5710): Facts and
// Cells.Cell switch `loading` on and off while each node stays the same object.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2NodeLoading?: (on: boolean) => void;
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
      </Pane>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
