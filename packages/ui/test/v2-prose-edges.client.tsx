import { render } from "solid-js/web";
import { Bar, Button, Dialog, Pane, Prose, Workspace } from "../src/v2";

// Reading text in its places (Prose): as the first part of a pane under its head (a page of Markdown), and in a dialog,
// which is a sheet on the phone. Its text stands on the text edge of its place, and under a head it keeps the air a
// section has, never sticking to the head's line.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const text = "## Hausordnung\n\nDie Werkstatt ist werktags von 8 bis 18 Uhr offen. Bitte räumt das Werkzeug nach der Arbeit auf.";

const root = document.getElementById("root");
if (!root) throw new Error("prose-edges: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Hausordnung" head={<Bar start={<Button variant="ghost" icon="pencil" label="Bearbeiten" />} />}>
        <Prose markdown={text} />
      </Pane>
      <Dialog title="Hausordnung lesen" open onOpenChange={() => {}} foot={<Button variant="primary">Verstanden</Button>}>
        <Prose markdown={text} />
      </Dialog>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
