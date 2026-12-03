import { For, render } from "solid-js/web";
import { Bar, Canvas, Pane, Text, Workspace } from "../src/v2";

// A record whose members run long and whose details hold beside them (`Canvas sticky`, test of
// src/v2/sticky-room.browser.test.ts), under a banner of the shell that takes height off the page above the workspace:
// the details take `var(--k2-sticky-room)` as their most height and scroll on their own.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("sticky room: #root is missing");
const rows = Array.from({ length: 80 }, (_, index) => `Mitglied ${index + 1}`);
const details = Array.from({ length: 40 }, (_, index) => `Angabe ${index + 1}`);
render(
  () => (
    <>
      <div class="zz-banner">Wartung heute ab 18 Uhr</div>
      <Workspace>
        <Pane label="Gruppe" head={<Bar start={<Text type="lead">Lager Süd</Text>} />}>
          <Canvas label="Gruppe" sticky>
            <div class="zz-grid">
              <ul class="zz-members">
                <For each={rows}>{(row) => <li>{row}</li>}</For>
              </ul>
              <aside class="zz-details">
                <For each={details}>{(row) => <p>{row}</p>}</For>
              </aside>
            </div>
          </Canvas>
        </Pane>
      </Workspace>
    </>
  ),
  root,
);
window.__k2Mounted = true;
