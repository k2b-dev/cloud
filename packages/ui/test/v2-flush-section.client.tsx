import { render } from "solid-js/web";
import { List, Pane, Row, Section, Workspace } from "../src/v2";

// Who has access in the settings of an app: a flush List as the direct child of a Section, one of plain words in a
// Section that folds, and one in a column of other content that has its own padding.

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const rows = (label: string) => (
  <List label={label} flush>
    <Row avatar={{ name: "Anna Roth" }} lines={["Anna Roth", "Person"]} end="Manage" />
    <Row mark={{ icon: "users", color: "#7c3aed" }} lines={["Workshop", "Group"]} end="Edit" />
  </List>
);

const root = document.getElementById("root");
if (!root) throw new Error("flush section: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Settings">
        <Section title="People and groups" summary="They open this base.">
          {rows("With signs")}
        </Section>
        <Section title="Agents" summary="They work in this base." onOpenChange={() => undefined}>
          <List label="Plain words" flush>
            <Row lines={["Planning"]} end="Edit" />
            <Row lines={["Invoices", "Reads only"]} end="View" />
          </List>
        </Section>
        <div data-probe="column" style={{ padding: "0 32px" }}>
          {rows("Column")}
        </div>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
