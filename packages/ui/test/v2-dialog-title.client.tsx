import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Button, Dialog, Pane, Text, Workspace } from "../src/v2";

// A dialog and a question whose title has a name in it that somebody else chose (dialog-title.browser.test.ts).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2ShowTitle: (title: string, kind: "dialog" | "question") => void;
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("dialog-title: #root is missing");
render(() => {
  const [title, setTitle] = createSignal<string>();
  window.__k2ShowTitle = (next, kind) => {
    if (kind === "dialog") return void setTitle(next);
    void Dialog.confirm({ title: next, description: "Du kannst die Ablage 30 Tage lang zurückholen.", confirm: "Löschen", danger: true });
  };
  return (
    <Workspace>
      <Pane label="Ablagen">
        <Text>Zwei Ablagen</Text>
      </Pane>
      <Dialog
        title={title() ?? ""}
        open={title() !== undefined}
        onOpenChange={() => setTitle(undefined)}
        foot={<Button variant="primary">Speichern</Button>}
      >
        <Text>Die Rechte gelten für die ganze Ablage.</Text>
      </Dialog>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
