import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { Button, Dialog, FileDrop, FileDropTarget, Pane, Text, Workspace } from "../src/v2";

// An attach dialog over a note's page that takes files anywhere (test of src/v2/file-drop.browser.test.ts): the
// dialog's `FileDrop` ("drop") takes what lands on it, the page behind the dialog ("page") nothing at all.
// `window.__k2Files` holds what each received.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

window.__k2Files = [];
const note = (what: string) => (files: File[]) => window.__k2Files.push(`${what}:${files.map((file) => file.name).join(",")}`);
const root = document.getElementById("root");
if (!root) throw new Error("file drop dialog: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Notiz">
          <Text>Kühlkette prüfen.</Text>
          <FileDropTarget label="Zum Einfügen an der Cursorstelle loslassen" onFiles={note("page")} />
          <Dialog title="Anhängen" wide open onOpenChange={() => {}} foot={<Button>Abbrechen</Button>}>
            <Text>Neben der Fläche</Text>
            <FileDrop onFiles={note("drop")} hint="bis 50 MB je Datei" />
          </Dialog>
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
