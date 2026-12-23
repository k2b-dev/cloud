import { render } from "solid-js/web";
import { Bar, Button, Facts, List, Nav, navRail, Pane, Row, Section, Text, VirtualList, Workspace } from "../src/v2";

// A main column with its context column (`Pane side={{ from: 1340 }}`, 360 px by default) in a workspace with a
// sidebar that collapses to a rail, a head and a top band, beside a host's rail (src/v2/split-room.browser.test.ts,
// #6177). `window.__k2SplitRoom` chooses before this bundle runs:
// - "split": both stand in a `Pane.Split`;
// - "virtual": as "split", the main column a windowed list;
// - "nested": the same split after a summary, so one surrounding pane scrolls both columns.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2SplitRoom?: "split" | "virtual" | "nested";
  }
}

const root = document.getElementById("root");
if (!root) throw new Error("split-room: #root is missing");

const ids = Array.from({ length: 400 }, (_, index) => index);
const receipts = () =>
  window.__k2SplitRoom !== "split" ? (
    <VirtualList label="Belege" items={ids} rowKey={(id) => String(id)} lines={2}>
      {(id) => <Row lines={[`Beleg ${id + 1}`, `${id + 3},40 € · Do., 17. Dez.`]} />}
    </VirtualList>
  ) : (
    <List label="Belege">
      {ids.slice(0, 40).map((id) => (
        <Row lines={[`Beleg ${id + 1}`, `${id + 3},40 € · Do., 17. Dez.`]} />
      ))}
    </List>
  );
const filters = () => (
  <>
    <Section title="Filter">
      <Facts
        items={[
          { label: "Zeitraum", value: "Dezember" },
          { label: "Konto", value: "Kasse" },
        ]}
      />
    </Section>
    <Section title="Zuletzt">
      {ids.slice(0, 12).map((id) => (
        <Row lines={[`Änderung ${id + 1}`, "Ada Renz · gestern"]} />
      ))}
    </Section>
  </>
);
const columns = () => (
  <>
    <Pane label="Haupt">{receipts()}</Pane>
    <Pane side={{ from: 1340 }} label="Kontext" width={{ min: 300, default: 360 }}>
      {filters()}
    </Pane>
  </>
);

render(
  () => (
    <Workspace
      sidebar={<Nav title="Belege" icon="file" groups={[{ items: [{ icon: "file", label: "Belege", href: "#", current: true }] }]} />}
      collapsible={navRail}
      head={<Bar start={<Text type="lead">Belege</Text>} end={<Button variant="primary">Neuer Beleg</Button>} />}
      top={<Text muted>Drei Belege warten.</Text>}
    >
      {window.__k2SplitRoom === "nested" ? (
        <Pane label="Übersicht">
          <Section title="Dezember">
            <Text>400 Belege</Text>
          </Section>
          <Pane.Split>{columns()}</Pane.Split>
        </Pane>
      ) : (
        <Pane.Split>{columns()}</Pane.Split>
      )}
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
