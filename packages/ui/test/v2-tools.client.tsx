import { render } from "solid-js/web";
import { Button, Canvas, Menu, Pane, Text, Tools, Workspace } from "../src/v2";

// A card ported from a mockup (the Spaces board, #4983): its head carries the card's deeds at its corner, with no bar
// to make them small. `Tools` is that place: its icon buttons stand at 28 px, as in a bar, without a height, padding or
// line of its own. A button in the card's body keeps the normal size, so the place, not the button, decides.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Pressed?: string[];
  }
}

const pressed = (what: string) => () => (window.__k2Pressed = [...(window.__k2Pressed ?? []), what]);
const root = document.getElementById("root");
if (!root) throw new Error("tools: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Board">
        <Canvas label="Board">
          <div data-port="" data-card="">
            <div data-card-head="">
              <Text>Wareneingang prüfen</Text>
              <Tools>
                <Button icon="pencil" label="Karte bearbeiten" onClick={pressed("edit")} />
                <Menu label="Weitere Aktionen" items={[{ label: "Kopieren", onClick: pressed("copy") }]} />
              </Tools>
            </div>
            <Button icon="plus" label="Aufgabe hinzufügen" onClick={pressed("add")} />
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
