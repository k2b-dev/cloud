import { render } from "solid-js/web";
import { Group, List, Pane, Row, Table, VirtualList, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __leadForm: "rows" | "list" | "table";
  }
}

// One-line rows with every lead, and virtual rows that end inside the pane and after a scroll.
const mark = { icon: "file-text", color: "#0f766e" };
const items = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `r${index}`, name: `Entry ${index}` }));
const root = document.getElementById("root");
if (!root) throw new Error("row-lead-centre: #root is missing");
const form = window.__leadForm;
const count = new URLSearchParams(location.hash.slice(1)).get("count") ?? "3";
render(
  () => (
    <Workspace>
      <Pane label="Notizen">
        {form === "rows" ? (
          <>
            <List label="Zeichen">
              <Row mark={mark} lines={["Marke"]} time="09:14" meta="Anna" />
              <Row mark={mark} lines={["Marke allein"]} />
            </List>
            <List label="Personen">
              <Row avatar={{ name: "Ada Renz" }} lines={["Person"]} time="09:14" />
            </List>
            <List label="Symbole">
              <Row icon="box" lines={["Symbol"]} time="09:14" />
            </List>
            <Group title="Gruppe">
              <List label="In der Gruppe">
                <Row mark={mark} lines={["Marke"]} href="#mark" />
                <Row avatar={{ name: "Ada Renz" }} lines={["Person"]} href="#person" />
              </List>
            </Group>
            <Group title="Personen">
              <List label="Nur Personen">
                <Row avatar={{ name: "Ada Renz" }} lines={["Person"]} href="#person" />
              </List>
            </Group>
          </>
        ) : form === "list" ? (
          <VirtualList label="Notizen" items={items(Number(count))} rowKey={(row) => row.id} restoreKey={`lead-${count}`} marked>
            {(row) => <Row mark={mark} lines={[row.name]} time="09:14" href={`#${row.id}`} />}
          </VirtualList>
        ) : (
          <Table
            label="Notizen"
            rows={items(Number(count))}
            rowKey={(row) => row.id}
            virtual={{ restoreKey: `lead-table-${count}` }}
            columns={[{ title: "Name", cell: (row) => row.name, mark: () => mark }]}
            phone={(row) => ({ lines: [row.name, "Zeile zwei"], mark })}
          />
        )}
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
