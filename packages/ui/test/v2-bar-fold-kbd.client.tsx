import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Bar, Button, Kbd, Pane, Text, Workspace } from "../src/v2";

// A head whose actions fold into "…" in a narrow column, the last first: "Suchen", last, carries its shortcut as keycaps (`Kbd`), which hold
// both keyboards. Every action writes its name to `window.__deeds`; `window.__k2Keys` changes its shortcut.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __deeds?: string[];
    __k2Keys?: (keys: string) => void;
  }
}

const deed = (name: string) => () => {
  window.__deeds = [...(window.__deeds ?? []), name];
};

const root = document.getElementById("root");
if (!root) throw new Error("bar fold kbd: #root is missing");
const [keys, setKeys] = createSignal("mod+k");
window.__k2Keys = setKeys;
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace
        head={
          <Bar
            start={
              <Text type="row" weight="strong">
                Angebot Lackfabrik Nordhaus
              </Text>
            }
            end={
              <>
                <Button icon="share" label="Teilen" onClick={deed("Teilen")} />
                <Button icon="printer" label="Drucken" onClick={deed("Drucken")} />
                <Button icon="download" onClick={deed("Exportieren")}>
                  Exportieren
                </Button>
                <Button icon="search" onClick={deed("Suchen")}>
                  Suchen <Kbd keys={keys()} />
                </Button>
              </>
            }
          />
        }
      >
        <Pane label="Angebot">
          <Text>Das Angebot.</Text>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
