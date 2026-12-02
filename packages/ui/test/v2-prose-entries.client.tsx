import { render } from "solid-js/web";
import { Canvas, List, Pane, Prose, Row, Section, Workspace } from "../src/v2";

// Reading text inside entries (Prose): a comment drawn in a Canvas (as Grids' record comments are), a row whose second
// line is a short Markdown note, and for comparison reading text as a part of the column itself, on the column's edge.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const comment = "Rücklicht-Kabel war **gebrochen**, getauscht.\n\n- Belag fehlt noch\n- Bremse hinten prüfen";

const root = document.getElementById("root");
if (!root) throw new Error("prose-entries: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Auftrag">
        <Section title="Kommentare">
          <Canvas label="Kommentare">
            <Prose compact markdown={comment} />
          </Canvas>
        </Section>
        <Section title="Verlauf">
          <List label="Verlauf">
            <Row avatar={{ name: "Jonas Kern" }} lines={["Jonas Kern hat eine Notiz geschrieben", <Prose compact markdown={comment} />]} />
          </List>
        </Section>
        <Prose markdown="Lesetext als Teil der Spalte steht auf ihrer Kante." />
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
