import { createSignal } from "solid-js";
import { isServer } from "solid-js/web";
import { Pane, Table, Workspace } from "../src/v2";

// A folder's files as Files lists them: a column that leads with the owner and names them, one that leads with who
// changed the file and says only when, and one whose two lines hold the name (test of #5364,
// src/v2/table-avatar-name.browser.test.ts). The column "Kontakt" holds the hard cases of comparing names: a name
// inside another ("Anna" in "Hanna Berg"), a name composed two ways (NFC and NFD), spaces of other kinds, a Turkish
// capital that a Turkish browser lowers otherwise than the server. Rendered on the server and hydrated in the browser; `window.__k2SetContact` changes a row's contact
// under the same key.

declare global {
  interface Window {
    __k2SetContact: (id: string, contact: { name: string; text: string }) => void;
  }
}

type File = { id: string; name: string; owner: string; editor: string; when: string; contact: { name: string; text: string } };

const start: File[] = [
  {
    id: "a",
    name: "Angebot.pdf",
    owner: "Nora Weber",
    editor: "Tobias Brandt",
    when: "heute, 09:42",
    contact: { name: "Anna", text: "Hanna Berg" },
  },
  {
    id: "b",
    name: "Lageplan.png",
    owner: "Lena Hoffmann",
    editor: "Jonas Keller",
    when: "gestern, 17:05",
    contact: { name: "José Pérez".normalize("NFC"), text: "José Pérez, Vertrieb".normalize("NFD") },
  },
  {
    id: "c",
    name: "Preise.xlsx",
    owner: "Mira Schulz",
    editor: "Mira Schulz",
    when: "Mo., 08:10",
    contact: { name: "Lena  Hoffmann", text: "Lena Hoffmann" },
  },
  { id: "d", name: "Rechnung.pdf", owner: "Ida Kurz", editor: "Ida Kurz", when: "Fr., 11:00", contact: { name: "Işık", text: "IŞIK" } },
];

export const Fixture = () => {
  const [files, setFiles] = createSignal(start);
  if (!isServer)
    window.__k2SetContact = (id, contact) => setFiles((list) => list.map((file) => (file.id === id ? { ...file, contact } : file)));
  return (
    <Workspace>
      <Pane label="Dateien">
        <Table
          label="Dateien"
          rows={files()}
          rowKey={(file) => file.id}
          columns={[
            { title: "Name", cell: (file) => file.name },
            { title: "Besitz", avatar: (file) => ({ name: file.owner }), cell: (file) => file.owner },
            { title: "Geändert", avatar: (file) => ({ name: file.editor }), cell: (file) => file.when },
            {
              title: "Zuletzt",
              avatar: (file) => ({ name: file.editor }),
              cell: (file) => ({ lines: [file.editor, "bearbeitet"] as const }),
            },
            { title: "Kontakt", avatar: (file) => ({ name: file.contact.name }), cell: (file) => file.contact.text },
          ]}
        />
      </Pane>
    </Workspace>
  );
};
