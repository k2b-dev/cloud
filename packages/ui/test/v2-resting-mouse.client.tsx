import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Field, List, Menu, type MenuItem, Pane, Row, Select, Workspace } from "../src/v2";

// Every kind of menu and list that can come under a mouse at rest (test of src/v2/resting-mouse.browser.test.ts): plain
// entries, sections under headings, a submenu to the side and one below its entry, the menu of a row (right-click, long
// press), a `Select` with a short list, with a long one and with a search. `window.__k2Rested` is every deed done and
// every value chosen.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Rested: string[];
  }
}

window.__k2Rested = [];
const did = (deed: string) => window.__k2Rested.push(deed);
const deeds = (prefix: string, count: number): MenuItem[] =>
  Array.from({ length: count }, (_, index) => ({ label: `${prefix} ${index + 1}`, onClick: () => did(`${prefix} ${index + 1}`) }));
const options = Array.from({ length: 40 }, (_, index) => ({ value: `Lager ${index + 1}`, label: `Lager ${index + 1}` }));

const root = document.getElementById("root");
if (!root) throw new Error("resting mouse: #root is missing");
render(() => {
  const [plain, setPlain] = createSignal("");
  const [short, setShort] = createSignal("");
  const [searched, setSearched] = createSignal("");
  return (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Aufträge">
          <div style={{ display: "flex", "flex-wrap": "wrap", gap: "8px", padding: "8px 16px" }}>
            <Menu items={deeds("Tat", 8)}>Taten</Menu>
            <Menu
              items={[
                { title: "Ablage", items: deeds("Ablage", 4) },
                {
                  title: "Antwortart",
                  choice: "",
                  onChoose: did,
                  items: ["Art a", "Art b", "Art c", "Art d"].map((value) => ({ value, label: value })),
                },
              ]}
            >
              Gruppen
            </Menu>
            <Menu items={[{ label: "Verschieben nach", items: deeds("Ziel", 8) }, ...deeds("Rest", 5)]}>Seitlich</Menu>
            <Menu
              items={Array.from({ length: 6 }, (_, index) => ({
                label: `Seite ${index + 1}`,
                href: `#${index + 1}`,
                onNavigate: () => void did(`Seite ${index + 1}`),
              }))}
            >
              Verweise
            </Menu>
            <Menu items={[...deeds("Vorher", 6), { label: "Exportieren", submenuBelow: true, items: deeds("Format", 6) }]}>Darunter</Menu>
          </div>
          <Field label="Lager">
            <Select options={options} value={plain()} onChange={(value) => (setPlain(value), did(value))} />
          </Field>
          <Field label="Gesucht">
            <Select
              search
              placeholder="Lager suchen"
              options={options}
              value={searched()}
              onChange={(value) => (setSearched(value), did(value))}
            />
          </Field>
          <List label="Offen">
            <Menu.Context items={deeds("Zeile", 8)} title="Auftrag" label="A-1042">
              <Row lines={["Einbauschrank Flur"]} onOpen={() => did("Zeile offen")} />
            </Menu.Context>
          </List>
          <Field label="Kurz">
            <Select options={options.slice(0, 7)} value={short()} onChange={(value) => (setShort(value), did(value))} />
          </Field>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
}, root);
window.__k2Mounted = true;
