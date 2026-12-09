import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { List, Pane, Row, StatusRow, Workspace } from "../src/v2";

// A selection whose deeds the app draws again with the same words (its actions are made anew, as an app's memo does
// when what is chosen changes), in a column too narrow for all of them: the fold's "…" must act on the buttons that
// stand now, not on those drawn before.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Draws the deeds again: new actions, the same words. */
    __k2DrawAgain?: () => void;
    /** Each deed pressed, with the drawing it came from. */
    __k2FoldPressed?: string[];
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("bar fold redrawn: #root is missing");
const [drawing, setDrawing] = createSignal(0);
window.__k2FoldPressed = [];
window.__k2DrawAgain = () => setDrawing((at) => at + 1);
const deed = (label: string, icon: string) => {
  const at = drawing();
  return { label, icon, onClick: () => window.__k2FoldPressed!.push(`${label} ${at}`) };
};
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane
          label="Dateien"
          status={
            <StatusRow
              lead=""
              selection={{
                count: "3 ausgewählt",
                actions: [
                  deed("Teilen", "share"),
                  deed("Verschieben", "folder-symlink"),
                  deed("Als ZIP laden", "download"),
                  deed("Löschen", "trash"),
                  deed("In Ordner kopieren", "copy"),
                  deed("PDFs zusammenführen", "stack-2"),
                ],
                clear: { label: "Auswahl aufheben", onClick: () => {} },
              }}
            />
          }
        >
          <List label="Dateien">
            <Row lines={["Ansicht Front Eiche.jpg"]} />
          </List>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
