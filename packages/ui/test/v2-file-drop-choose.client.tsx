import { render } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { FileDrop, Pane, Workspace } from "../src/v2";

// Two places to drop or pick files whose way to choose is the app's own (`FileDrop choose`), test of
// src/v2/file-drop-choose.browser.test.ts: "several" takes PDFs and pictures up to 1000 bytes, "one" takes one PDF.
// `window.__k2DropChoose` is what the app's chooser resolves or rejects (the test sets it); `window.__k2DropChosen` holds what
// each place received as "<who>:<names>", the rejected as "<who>-reject:<names>", and `__k2DropAsked` counts the choices.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2DropChosen: string[];
    __k2DropAsked: number;
    __k2DropChoose: () => Promise<readonly File[]>;
  }
}

window.__k2DropChosen = [];
window.__k2DropAsked = 0;
window.__k2DropChoose = async () => [];
const note = (what: string) => (files: File[]) => window.__k2DropChosen.push(`${what}:${files.map((file) => file.name).join(",")}`);
const choose = () => {
  window.__k2DropAsked += 1;
  return window.__k2DropChoose();
};
const root = document.getElementById("root");
if (!root) throw new Error("file drop choose: #root is missing");
render(
  () => (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Anhängen">
          <FileDrop
            onFiles={note("several")}
            onReject={note("several-reject")}
            accept=".pdf,image/*"
            maxSize={1000}
            hint="mehrere"
            choose={choose}
          />
          <FileDrop onFiles={note("one")} onReject={note("one-reject")} accept=".pdf" single hint="eine" choose={choose} />
        </Pane>
      </Workspace>
    </LocaleProvider>
  ),
  root,
);
window.__k2Mounted = true;
