import { Pane, Table, Workspace } from "../src/v2";

// A folder's files as Files lists them: a column that leads with the owner and names them, one that leads with who
// changed the file and says only when, and one whose two lines hold the name (test of #5364,
// src/v2/table-avatar-name.browser.test.ts). Rendered on the server and hydrated in the browser.

type File = { id: string; name: string; owner: string; editor: string; when: string };

const files: File[] = [
  { id: "a", name: "Angebot.pdf", owner: "Nora Weber", editor: "Tobias Brandt", when: "heute, 09:42" },
  { id: "b", name: "Lageplan.png", owner: "Lena Hoffmann", editor: "Jonas Keller", when: "gestern, 17:05" },
];

export const Fixture = () => (
  <Workspace>
    <Pane label="Dateien">
      <Table
        label="Dateien"
        rows={files}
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
        ]}
      />
    </Pane>
  </Workspace>
);
