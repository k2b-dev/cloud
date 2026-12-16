import { render } from "solid-js/web";
import { Button as ClassicButton } from "../src/actions/Button";
import { SegmentedControl as Segments } from "../src/actions/SegmentedControl";
import { Tabs as ControlledTabs } from "../src/actions/Tabs";
import { Button, Choice, List, Menu, Nav, Row, SegmentedControl, Table, Tabs, Tiles } from "../src/v2";

const root = document.getElementById("root");
if (!root) throw new Error("Missing test root");
const act = () => undefined;
const options = [
  { value: "a", label: "One" },
  { value: "b", label: "Two" },
  { value: "c", label: "Three", disabled: true },
];
render(
  () => (
    <>
      <div class="k2b-ui">
        <ClassicButton variant="subtle" onClick={act}>
          Analyze files
        </ClassicButton>
        <ControlledTabs ariaLabel="Line" value="a" variant="line" onValueChange={act} options={options} />
        <ControlledTabs ariaLabel="Pill" value="a" variant="pill" onValueChange={act} options={options} />
        <Segments ariaLabel="Legacy" value="a" onValueChange={act} options={options} />
      </div>
      <div class="k2-ui">
        <div style={{ width: "260px", height: "245px" }}>
          <Nav
            title="Office"
            icon="briefcase"
            groups={[
              {
                label: "Cash",
                items: [
                  { label: "Customers", icon: "users", href: "#customers" },
                  { label: "Register", icon: "cash", href: "#cash", count: "350.00", current: true },
                  { label: "Invoices", hint: "Received", items: [{ label: "All", icon: "file", href: "#bills" }] },
                  { label: "New", icon: "plus", onClick: act },
                ],
              },
            ]}
          />
        </div>
        <Button icon="calculator" onClick={act}>
          Count cash
        </Button>
        <Button icon="upload" variant="primary" href="#upload">
          Upload receipt
        </Button>
        <Button disabled href="#closed">
          Closed
        </Button>
        <Button busy onClick={act}>
          Working
        </Button>
        <button class="host-action" type="button" onClick={act}>
          Host button
        </button>
        <Tabs
          label="Customers"
          items={[
            { label: "All", href: "#all", count: 8, current: true },
            { label: "Listed", href: "#listed", count: 1 },
            { label: "Later", onClick: act },
            {
              label: "More",
              menu: [
                { label: "Open", onClick: act },
                { label: "Locked", onClick: act, disabled: true },
              ],
            },
          ]}
        />
        <SegmentedControl label="Period" value="a" options={options.slice(0, 2)} onChange={act} />
        <SegmentedControl label="Disabled period" disabled value="a" options={options.slice(0, 2)} />
        <Choice label="Method" name="method" options={["A", "B"]} />
        <Choice label="Unavailable" name="unavailable" disabled options={["C", "D"]} />
        <Button onClick={act}>Save</Button>
        <Button disabled onClick={act}>
          Disabled
        </Button>
        <List label="Records">
          <Row lines={["Read"]} href="#read" />
          <Row lines={["Edit"]} onOpen={act} />
          <Row lines={["Static"]} />
        </List>
        <Table
          label="Documents"
          rows={["Document"]}
          rowKey={(row) => row}
          open={() => ({ href: "#document" })}
          columns={[{ title: "Name", width: { min: 200, default: 320 }, cell: (row) => row }]}
        />
        <Tiles
          items={[
            { icon: "folder", title: "Folder", href: "#folder" },
            { icon: "file", title: "File", onOpen: act },
            { icon: "file", title: "Preview" },
          ]}
        />
        <Menu
          label="Options"
          items={[
            { label: "Rename", onClick: act },
            { label: "Unavailable", onClick: act, disabled: true },
          ]}
        />
      </div>
    </>
  ),
  root,
);
