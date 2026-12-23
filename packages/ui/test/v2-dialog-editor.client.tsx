import { render } from "solid-js/web";
import { Button, Dialog } from "../src/v2";

// A dialog whose first control is a rich text editor: no input, but a person types into it. `<html data-editor>` says
// how it is made: by its role, by `contenteditable`, or as text that cannot be changed (`fixed`), which is no field.
const kind = document.documentElement.dataset.editor;
const made = kind === "role" ? ({ role: "textbox", "aria-label": "Notiz" } as const) : { contentEditable: kind === "editable" };
const root = document.getElementById("root");
if (root)
  render(
    () => (
      <Dialog title="Notiz" open onOpenChange={() => {}} foot={<Button variant="primary">Speichern</Button>}>
        <div tabIndex={0} {...made}>
          Fassung reinigen
        </div>
      </Dialog>
    ),
    root,
  );
