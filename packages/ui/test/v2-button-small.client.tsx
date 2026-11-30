import { render } from "solid-js/web";
import { Bar, Button, Canvas, Menu, Pane, Text, Workspace } from "../src/v2";

// The edge row of a head ported from a mockup (spaces-v2-mockup v7, the item head: "‹ ›", "4 von 12" and its deeds): a
// plain v2 Bar in the port's markup is the place that makes its controls small (28 px), as everywhere a bar does; a
// port needs no size of its own. On a touch screen a finger still gets 44 px around each.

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
          <div data-port="">
            <Bar
              start={
                <>
                  <Button icon="chevron-up" label="Vorherige Aufgabe" onClick={pressed("up")} />
                  <Button icon="chevron-down" label="Nächste Aufgabe" onClick={pressed("down")} />
                  <Text type="meta">4 von 12</Text>
                </>
              }
              end={
                <>
                  <Button icon="lock-open">Freigeben</Button>
                  <Menu label="Weitere Aktionen" items={[{ label: "Kopieren", onClick: pressed("copy") }]} />
                </>
              }
            />
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
