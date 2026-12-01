import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import { Chip, List, Menu, Pane, Progress, Row, Table, Text, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
    __k2ReadyRows?: (ready: boolean) => void;
  }
}

const [ready, setReady] = createSignal(false);
window.__k2ReadyRows = setReady;
const dots = () => <Menu label="More" items={[{ label: "Open", onClick: () => {} }]} />;
const meta = () => <Text type="meta">PNG</Text>;
const contents = ["text", "meta", "control", "mixed", "chip", "progress", "empty"] as const;
const cell = (kind: (typeof contents)[number]) => {
  switch (kind) {
    case "text":
      return "Image";
    case "meta":
      return meta();
    case "control":
      return dots();
    case "mixed":
      return (
        <>
          <Show when={ready()}>{meta()}</Show>
          {dots()}
        </>
      );
    case "chip":
      return <Chip>Ready</Chip>;
    case "progress":
      return <Progress value={50} of={100} label="Decoding" />;
    case "empty":
      return null;
  }
};

const root = document.getElementById("root");
if (!root) throw new Error("row-geometry: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Geometry">
        <List label="Rows">
          <For each={[1, 2, 3] as const}>
            {(lines) => (
              <>
                <Row
                  lines={lines === 1 ? ["Image"] : lines === 2 ? ["Image", "Details"] : ["Image", "Details", "More details"]}
                  mark={{ icon: "photo" }}
                  end={
                    <>
                      <Show when={ready()}>{meta()}</Show>
                      {dots()}
                    </>
                  }
                />
                <Row
                  lines={lines === 1 ? ["Image"] : lines === 2 ? ["Image", "Details"] : ["Image", "Details", "More details"]}
                  time="09:14"
                  end={
                    <>
                      <Show when={ready()}>{meta()}</Show>
                      {dots()}
                    </>
                  }
                />
                <Row
                  lines={lines === 1 ? ["Image"] : lines === 2 ? ["Image", "Details"] : ["Image", "Details", "More details"]}
                  action={{ label: "Open", onClick: () => {} }}
                  end={<Show when={ready()}>{meta()}</Show>}
                />
              </>
            )}
          </For>
          <Row lines={["State", "Details"]} marks={<Chip>Ready</Chip>} />
          <Row lines={["Progress", "Details"]} end={<Progress value={50} of={100} label="Decoding" />} />
          <Row lines={["Last"]} />
        </List>
        <For each={["plain", "mark", "preview", "avatar"] as const}>
          {(lead) => (
            <Table
              rows={contents}
              columns={[
                {
                  title: "Name",
                  cell: () => "Image",
                  mark:
                    lead === "mark" || lead === "preview"
                      ? () => ({ icon: "photo", kind: lead === "preview" ? "PNG" : undefined })
                      : undefined,
                  avatar: lead === "avatar" ? () => ({ name: "Alex" }) : undefined,
                },
                { title: "Value", cell },
                { title: "Empty", cell: () => null },
              ]}
            />
          )}
        </For>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
