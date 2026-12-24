// Recipe: the first start of an app that has no data yet (the first notebook, the first base). No sidebar and no
// switcher: one line in the middle of the page and four cards, the blank way first, each with a preview of what it
// makes. A card opens the dialog that makes it.
import { Button, Inline, List, Pane, Row, Section, Text, type Tile, Tiles, Workspace } from "@k2b/ui/v2";

/** Notebooks' colour; an app passes its own (`var(--k2-app)` inside a Cloud page). */
const APP = "#ca8a04";

const notebooks: Tile[] = [
  {
    icon: "plus",
    title: "Blank notebook",
    meta: "1 page",
    color: APP,
    preview: { page: { title: "Welcome!", text: "Your first note. Just start writing, Markdown works too." } },
    onOpen: () => undefined,
  },
  {
    icon: "calendar-stats",
    title: "Journal",
    meta: "6 pages",
    color: APP,
    preview: { page: { title: "Journal", text: "Start here. Write a short note every day." } },
    onOpen: () => undefined,
  },
  {
    icon: "tools-kitchen-2",
    title: "Recipes and supplies",
    meta: "6 pages",
    color: APP,
    preview: {
      table: {
        columns: ["Ingredient", { label: "Quantity", align: "end" }, "Unit"],
        rows: [
          ["Onion", "1.2", "kg"],
          ["Eggs", "8", "pcs"],
          ["Flour", "1.5", "kg"],
        ],
      },
    },
    onOpen: () => undefined,
  },
  {
    icon: "books",
    title: "Reading list",
    meta: "4 pages",
    color: APP,
    preview: {
      table: {
        columns: ["Title", "Status"],
        rows: [
          ["Momo", "Reading"],
          ["Emma", "Read"],
          ["Heidi", "Read"],
        ],
      },
    },
    onOpen: () => undefined,
  },
];

const GRIDS = "#0d9488";
const bases: Tile[] = [
  // the empty way stays neutral; a thing with a colour (a template) shows its symbol on its tint
  { icon: "plus", title: "Blank base", meta: "No tables yet", preview: { icon: "plus" }, onOpen: () => undefined },
  {
    icon: "wallet",
    title: "Personal finances",
    meta: "5 tables",
    color: GRIDS,
    preview: {
      table: {
        columns: ["Date", { label: "Amount", align: "end" }, "Text"],
        rows: [
          ["3 Nov", "−980.00", "Rent"],
          ["5 Nov", "2,640.00", "Salary"],
          ["8 Nov", "−64.20", "Electricity"],
        ],
      },
    },
    onOpen: () => undefined,
  },
  {
    icon: "box",
    title: "Inventory",
    meta: "6 tables",
    color: GRIDS,
    preview: {
      table: {
        columns: ["Item", "Location", "Status"],
        rows: [
          ["Camera", "Shelf 2", "Lent out"],
          ["Headset", "Shelf 1", "Here"],
          ["Tripod", "Box 4", "Here"],
        ],
      },
    },
    onOpen: () => undefined,
  },
  {
    icon: "receipt",
    title: "Accounting",
    meta: "3 tables",
    color: GRIDS,
    preview: {
      table: {
        columns: ["No.", { label: "Amount", align: "end" }, "Customer"],
        rows: [
          ["041", "1,240.00", "Brandt"],
          ["042", "380.00", "Oswald"],
          ["043", "96.00", "Lindqvist"],
        ],
      },
    },
    onOpen: () => undefined,
  },
];

type Props = { app: string; line: string; tiles: readonly Tile[] };

// `grids`: the same first start in Grids, with the tables its templates make and a sign for the blank base.
export default function FirstStart(props: Partial<Props>) {
  return (
    <Workspace>
      <Pane label={props.app ?? "Notebooks"} center>
        <Text type="lead">{props.line ?? "Create your first notebook"}</Text>
        <Tiles variant="card" perRow={4} label="Ways to start" items={props.tiles ?? notebooks} />
        {/* the templates that have no card stay reachable: the dialog that makes it offers them all */}
        <Text type="meta" muted>
          You can pick from more templates when you create one.
        </Text>
      </Pane>
    </Workspace>
  );
}

// `single`: an app with one way to start puts its primary button under the line instead of cards, and the few entries
// a person still follows (here what is being deleted) in a section under it, in the start block's column.
const SingleStart = () => (
  <Workspace>
    <Pane label="Get started with Pulse" center>
      <Text type="lead">Create your first base</Text>
      <Inline>
        <Button variant="primary" icon="plus" onClick={() => undefined}>
          New base
        </Button>
      </Inline>
      <Section title="Being deleted">
        <List label="Being deleted">
          <Row mark={{ icon: "activity-heartbeat", color: "#2563eb" }} lines={["Autumn test base"]} />
          <Row
            mark={{ icon: "server", color: "#7c3aed" }}
            lines={["Old warehouse"]}
            end={<Button variant="ghost" label="Retry deletion of Old warehouse" icon="refresh" href="?retry=warehouse" />}
          />
        </List>
      </Section>
    </Pane>
  </Workspace>
);

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  grids: () => <FirstStart app="Grids" line="Create your first base" tiles={bases} />,
  single: () => <SingleStart />,
};
