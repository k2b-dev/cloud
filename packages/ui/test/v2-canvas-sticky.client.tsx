import { For } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Canvas, Pane, Text, Workspace } from "../src/v2";

// A letter being written in a thread (Mail's reply band): a `Canvas sticky` that flows in its pane, far taller than
// the view, with a foot that holds at the bottom of the pane's scroll (`position: sticky; bottom: 0`).

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("canvas-sticky: #root is missing");
render(
  () => (
    <Workspace head={<Bar start={<Text type="lead">Antwort</Text>} />}>
      <Pane label="Unterhaltung">
        <Canvas label="Antwort an Holzwerk Brandt" sticky>
          <div class="letter">
            <For each={Array.from({ length: 80 }, (_, index) => index + 1)}>
              {(index) => <p class="letter-line">Zeile {index}: Die Platten bitte in KW 49 liefern.</p>}
            </For>
            <div class="letter-foot">Senden</div>
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
