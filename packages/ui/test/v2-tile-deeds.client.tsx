import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Pane, Section, Tiles, Workspace } from "../src/v2";

// A strip of endpoints (Tiles with copy and menu): each tile its name, its address as the quiet line, a copy button
// for the address and its further deeds behind "…"; the first opens its page. What was pressed lands on window.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2TilePressed?: string[];
  }
}

window.__k2TilePressed = [];
const press = (what: string) => () => window.__k2TilePressed?.push(what);
const [pinned, setPinned] = createSignal(false);
const endpoint = (name: string, address: string, href?: string) => ({
  icon: "plug",
  title: name,
  meta: address,
  href,
  copy: { label: `Adresse von ${name}`, value: address },
  menu: [
    { label: "Umbenennen", icon: "pencil", onClick: press(`rename ${name}`) },
    { label: "Entfernen", icon: "trash", danger: true, onClick: press(`remove ${name}`) },
  ],
});

const root = document.getElementById("root");
if (!root) throw new Error("tile-deeds: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Werkzeug">
        <Section title="Endpunkte" count="3">
          <Tiles
            label="Endpunkte"
            items={[
              endpoint("Umwandeln", "https://tools.example.org/convert", "#convert"),
              endpoint("Prüfen", "https://tools.example.org/check"),
              endpoint("Zusammenfassen mit einem sehr langen Namen", "https://tools.example.org/summarize/documents/long"),
            ]}
          />
        </Section>
        <Tiles
          variant="media"
          label="Bilder"
          items={[
            {
              title: "Hof",
              icon: "photo",
              onOpen: press("Hof"),
              action: { icon: "info-circle", label: "Details zum Hof", href: "#hof" },
            },
            {
              title: "Halle",
              icon: "photo",
              onOpen: press("Halle"),
              action: {
                icon: "pin",
                label: "Halle anheften",
                get pressed() {
                  return pinned();
                },
                onClick: () => setPinned(!pinned()),
              },
            },
            {
              title: "Lager",
              icon: "photo",
              onOpen: press("Lager"),
              action: { icon: "pin", label: "Lager anheften", disabled: true, onClick: press("pin") },
            },
          ]}
        />
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
