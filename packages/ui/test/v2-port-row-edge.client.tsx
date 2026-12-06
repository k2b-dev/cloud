import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Button, Canvas, Dialog, Empty, Facts, Group, List, Notice, Pane, Row, Section, Workspace } from "../src/v2";

// A screen ported from its mockup (spaces-v2-mockup v7, settings "Workflow"): its own markup in a Canvas, marked
// `data-port`, places v2 Rows, Facts, an Empty, an inset Notice and a Section in its value column. There they start at
// that column's edge, as the mockup's status rows do; a Row in a v2 Section of the pane keeps the pane's text edge.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const portCss = `
.wf { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 40px; padding: 24px 32px; }
.wf-head { font: var(--k2-t-body); font-weight: 600; }
`;

const root = document.getElementById("root");
if (!root) throw new Error("port-row-edge: #root is missing");
const style = document.createElement("style");
style.textContent = portCss;
document.head.append(style);
const [dialog, setDialog] = createSignal(false);
render(
  () => (
    <Workspace>
      <Pane label="Workflow">
        <Canvas label="Workflow">
          <div class="wf" data-port="">
            <div class="wf-head">Statuses</div>
            <div class="wf-col" data-probe="col">
              <Row icon="circle-dot" lines={["Backlog"]} meta="412" />
              <Row icon="circle-dot" lines={["Planned"]} meta="88" />
              <Row icon="circle-dot" level={2} lines={["Planned · Review"]} meta="3" />
              <List label="In a list">
                <Row icon="circle-dot" lines={["In a v2 list"]} />
                <Facts items={[{ label: "Kept", value: "In a v2 list" }]} />
              </List>
              <Facts items={[{ label: "Address", value: "https://cloud.example/calendar/werkstatt.ics" }]} />
              <Notice inset tone="note">
                No other Space takes items yet.
              </Notice>
              <Empty icon="arrow-bounce" text="No destinations." />
              <Section
                title="API keys"
                summary="Keys for other programs."
                actions={[{ label: "New key", icon: "plus", onClick: () => setDialog(true) }]}
              >
                <Row icon="key" lines={["Build server"]} />
                <Facts items={[{ label: "Last used", value: "today" }]} />
                <Group title="Scopes" folded>
                  <Row icon="key" lines={["Read"]} />
                  <Facts items={[{ label: "Scope", value: "Spaces" }]} />
                  <Empty icon="key" text="No more scopes." />
                  <Notice inset tone="note">
                    Scopes inherit.
                  </Notice>
                </Group>
                <Dialog
                  title="New key"
                  open={dialog()}
                  onOpenChange={setDialog}
                  foot={<Button onClick={() => setDialog(false)}>Cancel</Button>}
                >
                  <Facts items={[{ label: "Level", value: "Read" }]} />
                </Dialog>
              </Section>
            </div>
          </div>
          <section class="wf-own" data-port="" data-probe="own">
            <Empty icon="history" text="Nothing happened yet." />
            {/* who has access, set into the port: flush with its edge, its faces and marks small */}
            <List label="Flush" flush>
              <Row avatar={{ name: "Anna Roth" }} lines={["Anna Roth", "Person"]} end="Manage" />
              <Row mark={{ icon: "users", color: "#7c3aed" }} lines={["Workshop", "Group"]} end="Edit" />
              <Row avatar={{ name: "Ben Ott" }} lines={["Ben Ott"]} end="View" />
            </List>
          </section>
        </Canvas>
        <Section title="Automatic columns">
          <Row icon="lock" lines={["Blocked"]} />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
