import { render } from "solid-js/web";
import { Bar, Pane, RecordHead, Section, Tabs, Text, Workspace } from "../src/v2";

// The areas of an open entry as tabs in its pane's `status`: under a head, under one that scrolls away with the column,
// without one, and in a `Bar` of their own. In each place they start where the title of the section below starts, and
// their words stand in the middle of their height.

declare global {
  interface Window {
    __statusTabs: "head" | "scrolls" | "alone" | "bar";
    __k2Mounted?: boolean;
  }
}

const Areas = () => (
  <Tabs
    label="Bereiche"
    items={[
      { label: "Konto", current: true, onClick: () => undefined },
      { label: "Gruppen", onClick: () => undefined },
      { label: "Sitzungen", onClick: () => undefined },
    ]}
  />
);

const root = document.getElementById("root");
if (!root) throw new Error("status tabs: #root is missing");
render(
  () => (
    <Workspace>
      <Pane
        label="Ada Renz"
        headScrolls={window.__statusTabs === "scrolls"}
        head={
          window.__statusTabs === "head" ? (
            <Bar start={<Text type="lead">Ada Renz</Text>} />
          ) : window.__statusTabs === "scrolls" ? (
            <RecordHead name="Ada Renz" />
          ) : undefined
        }
        status={window.__statusTabs === "bar" ? <Bar start={<Areas />} /> : <Areas />}
      >
        <Section title="Anmeldung">
          <Text>Angemeldet seit 12. November</Text>
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
