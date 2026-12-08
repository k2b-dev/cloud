import { render } from "solid-js/web";
import { Button, Icon, List, Pane, Row, Table, Text, Workspace } from "../src/v2";

declare global {
  interface Window {
    __k2Mounted?: boolean;
  }
}

const name = () => <span data-baseline="name">Teil</span>;
const number = () => <span data-baseline="number">12</span>;
const unit = () => (
  <Text muted>
    <span data-baseline="unit">St.</span>
  </Text>
);
const deviation = () => (
  <Text tone="bad" weight="strong">
    <Icon name="camera" />
    <span data-baseline="deviation">2 defekt</span>
  </Text>
);
const code = () => <span data-baseline="code">B-05-1</span>;
const dots = () => <Button icon="dots" label="Mehr" variant="ghost" />;
// Deliberately mix the supported 12/16 and 13/20 roles too: sharing a baseline must not depend on identical fonts.
const meta = () => (
  <Text type="meta" mono>
    <span data-baseline="meta">EP-2023</span>
  </Text>
);

const root = document.getElementById("root");
if (!root) throw new Error("row-baseline: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Positionen">
        <Table
          rows={["plain"]}
          columns={[
            { title: "Name", cell: name, width: { fixed: 100 } },
            { title: "Anzahl", cell: number, align: "end", width: { fixed: 80 } },
            { title: "Einheit", cell: unit, width: { fixed: 80 } },
            { title: "Abweichung", cell: deviation, width: { fixed: 140 } },
            { title: "Code", cell: code, width: { fixed: 100 } },
            { title: "Zeichen", cell: meta, width: { fixed: 100 } },
            { title: "Aktionen", cell: dots, width: { fixed: 80 } },
          ]}
        />
        <Table
          rows={["mark"]}
          columns={[
            { title: "Name", cell: name, mark: () => ({ icon: "box", color: "#0f766e" }) },
            { title: "Zeichen", cell: meta },
            { title: "Aktionen", cell: dots },
          ]}
        />
        <List label="Positionen">
          <Row
            icon="box"
            lines={[
              <>
                {name()} {number()} {unit()} {deviation()} {code()}
              </>,
            ]}
            meta={meta()}
            time={<span data-baseline="time">09:14</span>}
            end={dots()}
          />
        </List>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
