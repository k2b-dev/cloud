import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Pane, Table, Text, Workspace } from "../src/v2";

// A table in one group whose head holds the links the test names (src/v2/table-group-focus.browser.test.ts).

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Draws the group head anew, with links of these names. */
    __headLinks?: (names: string[]) => void;
  }
}

const [names, setNames] = createSignal(["Details"]);
window.__headLinks = setNames;

const root = document.getElementById("root");
if (!root) throw new Error("table-group-focus: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Storage">
        <Table
          label="Storage"
          rows={[{ name: "Files" }]}
          columns={[{ title: "Name", cell: (row) => row.name }]}
          rowKey={(row) => row.name}
          phone={(row) => ({ lines: [row.name, row.name] })}
          group={() => ({
            key: "b",
            // the names are read in the head itself, so the whole head is drawn anew, as for a new group object
            head: () => {
              const drawn = names();
              return drawn.map((name) => <Text href={`#${name.toLowerCase()}`}>{name}</Text>);
            },
          })}
        />
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
