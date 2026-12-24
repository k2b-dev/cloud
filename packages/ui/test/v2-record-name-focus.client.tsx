import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Button, List, Pane, RecordHead, Row, Text, Workspace } from "../src/v2";

// A list whose row opens a detail and then moves the focus to the detail's name, as an app does for the keyboard. The
// head is the record's own block (`block`), or a bar with the name alone (`bar`) or with a line under it (`bar-meta`).

declare global {
  interface Window {
    __nameHead: "block" | "bar" | "bar-meta";
    __k2Mounted?: boolean;
  }
}

const name = "Sankt Johann";
const Head = () => {
  const actions = <Button icon="star" label="Merken" />;
  return window.__nameHead === "block" ? (
    <RecordHead name={name} meta="Ort" actions={actions} />
  ) : (
    <Bar start={<RecordHead name={name} meta={window.__nameHead === "bar-meta" ? "Ort" : undefined} />} end={actions} />
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("record name focus: #root is missing");
render(() => {
  const [open, setOpen] = createSignal(false);
  const openDetail = () => {
    setOpen(true);
    document.querySelector<HTMLElement>("h1[data-k2-name]")?.focus();
  };
  return (
    <Workspace>
      <Pane.Split>
        <Pane label="Orte">
          <List label="Orte">
            <Row lines={[name]} current={open()} onOpen={openDetail} />
          </List>
        </Pane>
        <Show when={open()}>
          <Pane label={name} detail head={<Head />}>
            <Text>Heute sonnig.</Text>
          </Pane>
        </Show>
      </Pane.Split>
    </Workspace>
  );
}, root);
window.__k2Mounted = true;
