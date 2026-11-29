import { render } from "solid-js/web";
import { Canvas, Pane, Prose, Workspace } from "../src/v2";

// A page of Markdown with a table in it (Prose markdown), as Tools shows a converted document: a heading, a sentence,
// a table with a column of amounts, and a sentence after it; once directly in a pane, once as the preview drawn in a
// Canvas with its own padding (Tools "So liest es sich").

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const markdown = `## Angebot 4471

Die Platten kommen in KW 49, wenn bis Freitag bestellt wird.

| Position | Menge | Preis |
| :-- | --: | --: |
| Eichenplatte 40 mm | 14 | 2.380,00 € |
| Kantenöl | 2 | 46,00 € |

Die Lieferung kommt auf zwei Paletten.`;

const root = document.getElementById("root");
if (!root) throw new Error("prose-table-edge: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Dokument">
        <Prose markdown={markdown} />
      </Pane>
      <Pane label="So liest es sich">
        <Canvas label="So liest es sich" height={640}>
          <div style={{ height: "100%", overflow: "auto", padding: "16px 20px", "box-sizing": "border-box" }}>
            <Prose markdown={markdown} />
          </div>
        </Canvas>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
