import { createSignal, Show } from "solid-js";
import { isServer } from "solid-js/web";
import { LocaleProvider } from "../src/intl/locale";
import { type DroppedFolders, FileDrop, FileDropTarget, Pane, Row, Section, Text, Workspace } from "../src/v2";

// A note's page that takes pictures anywhere (`FileDropTarget`, "page"), a box of its own inside it that takes files
// too ("box"), and, as an attach dialog holds it, a place to drop or pick files (`FileDrop`, "drop"); test of
// src/v2/file-drop.browser.test.ts. `window.__k2Files` holds what each received as "<who>:<names>", the rejected as
// "<who>-reject:<names>", the folders of a folder drop on the box as "box-folders:<paths>|<unreadable>";
// `window.__k2Off` turns the page's or the box's target off, or takes the box away. A panel out
// of sight holds a target of its own ("hidden"). An editor in the page reads dropped files itself and keeps the drop
// from going on, as CodeMirror does ("editor").

declare global {
  interface Window {
    __k2Files: string[];
    /** The answer a folder of the test held back ("silent"), to give it after the read's deadline. */
    __k2Late?: () => void;
    /** Gives the first batch of the folder named "slow". */
    __k2Slow?: () => void;
    __k2Off: { page: (off: boolean) => void; box: (off: boolean) => void; removeBox: () => void };
  }
}

const note = (what: string) => (files: File[], dropped?: DroppedFolders) => {
  if (isServer) return;
  // a file from a dropped folder says its path from the drop, as one picked with the folder dialog does
  window.__k2Files.push(`${what}:${files.map((file) => file.webkitRelativePath || file.name).join(",")}`);
  if (dropped) window.__k2Files.push(`${what}-folders:${dropped.folders.join(",")}|${dropped.unreadable.join(",")}`);
};

export const Fixture = () => {
  const [pageOff, setPageOff] = createSignal(false);
  const [boxOff, setBoxOff] = createSignal(false);
  const [boxThere, setBoxThere] = createSignal(true);
  if (!isServer) window.__k2Off = { page: setPageOff, box: setBoxOff, removeBox: () => setBoxThere(false) };
  return (
    <LocaleProvider locale="de">
      <Workspace>
        <Pane label="Notiz">
          <Text>Kühlkette prüfen: Die Lieferung aus Hamburg kommt am Donnerstag.</Text>
          <FileDropTarget
            label="Zum Einfügen an der Cursorstelle loslassen"
            accept="image/*"
            onFiles={note("page")}
            onReject={note("page-reject")}
            disabled={pageOff()}
            // the page takes whole folders too, at most 150 entries in one drop (this test's own budget)
            folders={{ maxEntries: 150, onTooMany: () => window.__k2Files.push("page-too-many") }}
          />
          <div class="zz-box" style={{ position: "relative", height: "120px", margin: "0 20px" }}>
            <Show when={boxThere()}>
              <FileDropTarget
                label="In den Kasten legen"
                onFiles={note("box")}
                disabled={boxOff()}
                // the box takes whole folders, at most six entries in one drop (this test's own budget)
                folders={{ maxEntries: 6, onTooMany: () => window.__k2Files.push("box-too-many") }}
              />
            </Show>
          </div>
          <div
            class="zz-editor"
            contentEditable
            style={{ height: "60px", margin: "0 20px" }}
            on:drop={(event: DragEvent) => {
              event.preventDefault();
              window.__k2Files.push(`editor:${[...(event.dataTransfer?.files ?? [])].map((file) => file.name).join(",")}`);
            }}
          />
          <div class="zz-hidden" style={{ position: "relative", display: "none" }}>
            <FileDropTarget label="Versteckt" onFiles={note("hidden")} />
          </div>
          <FileDrop onFiles={note("drop")} onReject={note("reject")} accept=".pdf,image/*" hint="bis 50 MB je Datei" />
          <Section title="Anhänge" count={1}>
            <Row lines={["Angebot-0412.pdf", "PDF · 412 KB"]} />
          </Section>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
};
