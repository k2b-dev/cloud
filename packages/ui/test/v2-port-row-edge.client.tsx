import { render } from "solid-js/web";
import { Canvas, List, Pane, Row, Section, Workspace } from "../src/v2";

// A screen ported from its mockup (spaces-v2-mockup v7, settings "Workflow"): its own markup in a Canvas, marked
// `data-port`, places v2 Rows in its value column. There they start at that column's edge, as the mockup's status
// rows do; a Row in a v2 Section keeps the pane's text edge.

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
              </List>
            </div>
          </div>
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
