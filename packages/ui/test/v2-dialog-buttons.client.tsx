import { render } from "solid-js/web";
import { Button, Dialog, Field, Input, Pane, Text, Workspace } from "../src/v2";

// A dialog with the buttons a test asks for (`__k2ButtonsStart`): a label that starts with "!" is a red button, the
// last one is the main action.

declare global {
  interface Window {
    __k2ButtonsStart: { foot?: string[]; touch?: boolean };
  }
}

const start = window.__k2ButtonsStart;
const labels = start.foot ?? ["Abbrechen", "Senden"];

const root = document.getElementById("root");
if (!root) throw new Error("dialog-buttons: #root is missing");
render(
  () => (
    <Workspace touch={start.touch}>
      <Pane label="Anträge">
        <Text>Antrag 2611-042</Text>
      </Pane>
      <Dialog
        title="Vorschau"
        open
        onOpenChange={() => undefined}
        foot={
          <>
            {labels.map((label, index) => (
              <Button variant={index === labels.length - 1 ? "primary" : undefined} danger={label.startsWith("!")}>
                {label.replace("!", "")}
              </Button>
            ))}
          </>
        }
      >
        <Field name="note" label="Angabe">
          <Input value="Wert" />
        </Field>
      </Dialog>
    </Workspace>
  ),
  root,
);
