import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import {
  Button,
  Chip,
  type Column,
  Dialog,
  Facts,
  Group,
  Inline,
  List,
  Menu,
  Pane,
  Popover,
  pageAccent,
  Row,
  Table,
  Text,
  Workspace,
} from "../src/v2";

// What stands in a shared Table (src/v2/table-content.browser.test.ts): `foreign` holds the same parts twice, once beside
// a table and once in the details of its open row and in the layers that a cell opens; `inks` holds every ink a cell may
// use, in the open row and in the chosen one (src/v2/table-contrast.browser.test.ts).

declare global {
  interface Window {
    __tableContent: { scene: "foreign" | "inks" };
    /** The page's own accent, as a person picks it. */
    __accent: (color: string | undefined) => void;
  }
}

type Order = { id: string; name: string; customer: string };
const orders: Order[] = [
  { id: "a", name: "Oak shelf", customer: "Northwind Studio" },
  { id: "b", name: "Walnut table", customer: "Blue Harbor Books" },
  { id: "c", name: "Ash bench", customer: "Maple and Stone" },
];
const noop = () => undefined;
const phone = () => window.innerWidth < 1024;

/** The parts a table can hold besides its rows. */
const Parts = (props: { name: string }) => (
  <div data-parts>
    <Text muted>Packed on Tuesday</Text>
    <Text tone="ok">Paid</Text>
    <Inline>
      <Button>Print</Button>
      <Button href="#print">Open</Button>
      <Chip icon="tag">Fragile</Chip>
      <Text href="#customer">Customer</Text>
    </Inline>
    <Facts items={[{ label: "Shelf", value: "12" }]} />
    <List label={`Parts of ${props.name}`}>
      <Row lines={["Board", "Two pieces"]} href="#board" time="09:12" />
      <Row lines={["Screws"]} href="#screws" current />
      <Row lines={["Glue", "One bottle"]} />
    </List>
    <Group title="Places" count={2}>
      <Row lines={["Hall one", "Shelf 12"]} href="#hall" />
      <Row lines={["Hall two"]} onOpen={noop} />
    </Group>
  </div>
);

/** The layers a cell can open. */
const Layers = (props: { name: string }) => {
  const [dialog, setDialog] = createSignal(false);
  return (
    <Inline>
      <Popover label={`Panel of ${props.name}`} title="Order" icon="info-circle" content={<Parts name={`${props.name} panel`} />} />
      <Button onClick={() => setDialog(true)}>{`Dialog of ${props.name}`}</Button>
      <Dialog title={`Order ${props.name}`} open={dialog()} onOpenChange={setDialog} foot={<Button>Save</Button>}>
        <Parts name={`${props.name} dialog`} />
      </Dialog>
      <Menu
        label={`Menu of ${props.name}`}
        icon="dots"
        items={[
          { label: "Copy", icon: "copy", onClick: noop },
          { label: "Delete", icon: "trash", danger: true, onClick: noop },
        ]}
      />
    </Inline>
  );
};

const Foreign = () => (
  <Pane label="Orders">
    <div data-copy="beside">
      {/* on the phone the layers of a table open from a row, so beside it they do too */}
      {phone() ? (
        <List label="Layers">
          <Row lines={["Oak shelf", "Northwind Studio"]} marks={<Layers name="beside" />} />
        </List>
      ) : (
        <Layers name="beside" />
      )}
      <Parts name="beside" />
    </div>
    <div data-copy="table">
      <Table
        label="Orders"
        rows={orders}
        rowKey={(row) => row.id}
        open={(row) => ({ href: `#${row.id}` })}
        current="a"
        expand={{ content: () => <Parts name="inside" /> }}
        columns={[
          { title: "Order", cell: (row) => row.name },
          { title: "Customer", cell: (row) => row.customer },
          { title: "Deeds", width: { fixed: 420 }, cell: (row) => (row.id === "a" ? <Layers name="inside" /> : "None") },
        ]}
        phone={(row) => ({ lines: [row.name, row.customer], marks: row.id === "a" ? <Layers name="inside" /> : undefined })}
      />
    </div>
  </Pane>
);

const tones = ["ok", "warn", "bad", "ai", "draft", "app"] as const;
const words = () => (
  <Inline>
    <Text muted>Muted</Text>
    {tones.map((tone) => (
      <Text tone={tone}>{tone}</Text>
    ))}
  </Inline>
);
const inks: Column<Order>[] = [
  { title: "Order", cell: (row) => ({ lines: [row.name, row.customer] }), width: { min: 160, default: 260 } },
  { title: "Words", cell: words, width: { fixed: 420 } },
  {
    id: "note",
    title: "Note",
    cell: () => ({ lines: ["Note", "Quiet note"] }),
    width: { fixed: 160 },
    editor: { input: "text", value: () => "Note", save: async () => undefined },
  },
];
const Inks = () => (
  <Pane label="Orders">
    <Table
      label="Orders"
      rows={orders}
      rowKey={(row) => row.id}
      columns={inks}
      open={(row) => ({ href: `#${row.id}` })}
      current="a"
      select={{ selected: ["b"], onChange: noop, all: "All orders", row: (row) => row.name }}
      phone={(row) => ({ lines: [row.name, row.customer], marks: words() })}
    />
  </Pane>
);

const root = document.getElementById("root");
if (!root) throw new Error("table content: #root is missing");
const [accent, setAccent] = createSignal<string>();
window.__accent = setAccent;
render(() => <Workspace accent={pageAccent(accent())}>{window.__tableContent.scene === "inks" ? <Inks /> : <Foreign />}</Workspace>, root);
