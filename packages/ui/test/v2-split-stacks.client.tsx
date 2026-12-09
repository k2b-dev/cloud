import { render } from "solid-js/web";
import { Facts, List, Pane, Row, Section, Workspace } from "../src/v2";

// A split of ordinary columns inside a column (src/v2/split-stacks.browser.test.ts, #6118). `window.__k2StackCase`
// chooses before this bundle runs:
// - "two": an order beside its invoice, two columns without a width: they need 400 + 1 + 400 = 801 px beside each other;
// - "sized": its items (320 to 380 px) beside the order: they need 320 + 1 + 400 = 721 px.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2StackCase?: "two" | "sized";
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("split-stacks: #root is missing");

const items = (label: string) => (
  <List label={label}>
    {Array.from({ length: 16 }, (_, index) => (
      <Row lines={[`${label} ${index + 1}`, `${index + 1} × 12,40 €`]} />
    ))}
  </List>
);
const order = () => (
  <Pane label="Auftrag">
    <Section title="Auftrag A-2612-0031">
      <Facts
        fixedLabels
        items={[
          { label: "Kunde", value: "Atelier Nordlicht · K-20417" },
          { label: "Lieferung", value: "Do., 17. Dez." },
        ]}
      />
    </Section>
    {items("Auftragsposten")}
  </Pane>
);

render(
  () => (
    <Workspace>
      <Pane label="Vorgang A-2612-0031">
        {window.__k2StackCase === "sized" ? (
          <Pane.Split>
            <Pane label="Posten" width={{ min: 320, default: 380 }}>
              {items("Posten")}
            </Pane>
            {order()}
          </Pane.Split>
        ) : (
          <Pane.Split>
            {order()}
            <Pane label="Rechnung">
              <Section title="Rechnung RE-2612-0058">
                <Facts
                  fixedLabels
                  items={[
                    { label: "Offen", value: "198,40 €" },
                    { label: "Fällig", value: "Do., 31. Dez." },
                  ]}
                />
              </Section>
              {items("Rechnungsposten")}
            </Pane>
          </Pane.Split>
        )}
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
