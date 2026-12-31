import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Menu, Pane, Workspace } from "../src/v2";

// A menu that gets more entries while it is open (test of src/v2/menu-grows.browser.test.ts), as a reply's "…" once its
// draft is open: `window.__k2MenuGrows()` brings a section in front of the last entries. And one whose submenu takes
// several, where each tick gives the menu new entries.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2MenuGrows: () => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("menu grows: #root is missing");
const [grown, setGrown] = createSignal(false);
const [states, setStates] = createSignal<readonly string[]>([]);
window.__k2MenuGrows = () => setGrown(true);
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Antwort">
          <Menu
            label="Mehr"
            items={[
              { title: "Entwurf", items: [{ label: "In ein Fenster lösen" }] },
              ...(grown() ? [{ title: "Gemeinsam", items: [{ label: "Entwurf kopieren" }] }] : []),
              { label: "Mit KI schreiben" },
              { label: "Groß schreiben" },
              { label: "Verwerfen", danger: true },
            ]}
          />
          <Menu
            label="Filter"
            items={[
              {
                title: "Häufig",
                items: [
                  {
                    label: "Zustand",
                    meta: states().join(", ") || undefined,
                    items: ["Offen", "In Arbeit", "Fertig", "Wartet auf eine Antwort des Lieferanten"].map((label) => ({
                      label,
                      checked: states().includes(label),
                      onClick: () => setStates((now) => (now.includes(label) ? now.filter((each) => each !== label) : [...now, label])),
                    })),
                  },
                ],
              },
            ]}
          />
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
