import { render } from "solid-js/web";
import { Button, Canvas, Menu, Pane, Workspace } from "../src/v2";

// Controls in markup ported from a mockup (spaces-v2-mockup v7, the item head's edge row: "‹ ›", "4 von 12" and its
// deeds): there they stand outside a v2 bar or row, so they take the small size by name (size="small", 28 px). A port
// may not restyle v2's buttons itself. On a touch screen a finger still gets 44 px.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2Pressed?: string[];
  }
}

const pressed = (what: string) => () => (window.__k2Pressed = [...(window.__k2Pressed ?? []), what]);
const root = document.getElementById("root");
if (!root) throw new Error("button-small: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Aufgabe">
        <Canvas label="Aufgabe">
          <div data-port="" style={{ display: "flex", "align-items": "center", gap: "4px", padding: "10px 20px" }}>
            <Button size="small" icon="chevron-up" label="Vorherige Aufgabe" onClick={pressed("up")} />
            <Button size="small" icon="chevron-down" label="Nächste Aufgabe" onClick={pressed("down")} />
            <span style={{ font: "var(--k2-t-meta)", color: "var(--k2-subtle)", "margin-right": "auto" }}>4 von 12</span>
            <Button size="small" icon="lock-open">
              Freigeben
            </Button>
            <Menu size="small" label="Weitere Aktionen" items={[{ label: "Kopieren", onClick: pressed("copy") }]} />
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
