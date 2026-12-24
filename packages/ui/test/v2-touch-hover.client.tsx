import { render } from "solid-js/web";
import { Button, Chip, Disclosure, Notice, Pane, Section, Table, Text, Tiles, Tools, Workspace } from "../src/v2";

// One of each kind of part that answers the pointer. Nothing changes when a part is pressed, so what a tap leaves
// behind is the browser's own `:hover`.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const nothing = () => undefined;
const root = document.getElementById("root");
if (!root) throw new Error("touch hover: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Workshop">
        <Notice tone="warn" actions={[{ label: "Look again", onClick: nothing }]} primary={{ label: "Order now", onClick: nothing }}>
          Four boxes are left.
        </Notice>
        <Section title="Parts">
          <Tools>
            <Button onClick={nothing}>Secondary</Button>
            <Button variant="ghost" onClick={nothing}>
              Ghost
            </Button>
            <Chip remove={{ name: "Remove Ada", onClick: nothing }}>Ada</Chip>
          </Tools>
          <Text href="#there">Link</Text>
          <Disclosure title="Disclosure" open={false} onOpenChange={nothing}>
            Hidden
          </Disclosure>
          <Tiles variant="card" items={[{ icon: "database", title: "Card", onOpen: nothing }]} />
          <Tiles
            variant="media"
            items={[{ icon: "photo", title: "Picture", onOpen: nothing }]}
            select={{ selected: [], onChange: nothing }}
          />
          <Table
            label="Stock"
            rows={[
              { name: "Screws", place: "Rack 1" },
              { name: "Dowels", place: "Rack 2" },
            ]}
            rowKey={(row) => row.name}
            columns={[
              { title: "Name", cell: (row) => row.name, sort: { onSort: nothing } },
              { title: "Place", cell: (row) => row.place },
            ]}
            phone={(row) => ({ lines: [row.name, row.place] })}
          />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
