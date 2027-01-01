import { For, type JSX, Match, Switch } from "solid-js";
import { Dynamic } from "solid-js/web";
import {
  Bar,
  Canvas,
  type Column,
  Dialog,
  Group,
  Notice,
  Pane,
  RecordHead,
  Row,
  Section,
  Table,
  Tabs,
  Text,
  Tiles,
  Workspace,
} from "../src/v2";

// A table in every place a page can put it (src/v2/table-headings.browser.test.ts). All names are invented.

export type HeadingsPlace =
  | "column"
  | "wrapper"
  | "wrappers"
  | "contents"
  | "section"
  | "sections"
  | "below"
  | "island"
  | "canvas"
  | "split"
  | "split wrapper"
  | "head"
  | "head wrapper"
  | "bar"
  | "dialog"
  | "card"
  | "area"
  | "padded area"
  | "center"
  | "center area"
  | "away"
  | "away detail"
  | "head area";
export type HeadingsKind =
  | "plain"
  | "long"
  | "groups"
  | "long groups"
  | "tree"
  | "sticky"
  | "details"
  | "group details"
  | "phone groups"
  | "nested"
  | "nested groups"
  | "phone nested"
  | "phone nested groups"
  | "phone details"
  | "phone group details";
/** `open`: the row whose details are open; `inner`: the table in them is wider than the window. */
export type HeadingsScene = {
  place: HeadingsPlace;
  kind?: HeadingsKind;
  wide?: boolean;
  two?: boolean;
  rows?: number;
  open?: string;
  inner?: "wide";
  /** The padding of the application's own scroll area. */
  pad?: number;
};

type Order = { id: string; customer: string; amount: string; lines?: Order[] };
const customers = ["Northwind Studio", "Blue Harbor Books", "Maple and Stone"];
const orders = (count: number): Order[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `A-${100 + index}`,
    customer: customers[index % 3] ?? "",
    amount: `${(index + 1) * 12} €`,
  }));

const columns = (wide: boolean): Column<Order>[] => [
  { title: "Order", width: { min: 60, default: 100 }, cell: (row) => row.id },
  { title: "Customer", width: { min: 60, default: 120 }, rest: true, cell: (row) => row.customer },
  ...(wide
    ? Array.from({ length: 9 }, (_, index) => ({
        title: `Month ${index + 1}`,
        width: { min: 120, default: 240 },
        cell: (row: Order) => row.amount,
      }))
    : []),
  { title: "Amount", width: { min: 52, default: 80 }, align: "end", cell: (row) => row.amount },
];

const Orders = (props: { scene: HeadingsScene; label: string }) => {
  const kind = () => props.scene.kind ?? "plain";
  const long = () => kind().startsWith("long");
  const rows = orders(props.scene.rows ?? (long() ? 2000 : 60));
  const at = new Map(rows.map((row, index) => [row.id, index]));
  const group = (row: Order) => {
    const key = `Shelf ${Math.floor((at.get(row.id) ?? 0) / 9) + 1}`;
    return { key, head: () => key };
  };
  return (
    <Table
      label={props.label}
      rows={rows}
      rowKey={(row) => row.id}
      columns={columns(props.scene.wide ?? false)}
      open={(row) => ({ href: `#${row.id}` })}
      virtual={long() ? {} : undefined}
      sticky={kind() === "sticky"}
      phone={kind().startsWith("phone") ? (row) => ({ lines: [row.customer, row.id] }) : undefined}
      group={/group/.test(kind()) ? group : undefined}
      tree={
        kind() === "tree"
          ? {
              branch: (row) => !row.id.includes("/"),
              children: (row) => orders(3).map((line) => ({ ...line, id: `${row.id}/${line.id}` })),
              expanded: ["A-101", "A-104"],
              onExpandedChange: () => {},
            }
          : undefined
      }
      expand={
        kind().endsWith("details")
          ? {
              open: props.scene.open ?? "A-102",
              onOpenChange: () => {},
              content: () => (
                <Table
                  label="Parts"
                  rows={orders(props.scene.rows ?? 30)}
                  rowKey={(row) => row.id}
                  open={(row) => ({ href: `#part-${row.id}` })}
                  columns={columns(props.scene.inner === "wide")}
                />
              ),
            }
          : undefined
      }
    />
  );
};

const detailsKind = (nested: HeadingsKind | undefined): HeadingsKind =>
  `${nested?.startsWith("phone") ? "phone " : ""}${nested?.endsWith("groups") ? "group " : ""}details` as const;

const Tables = (props: { scene: HeadingsScene }) => (
  <>
    {props.scene.kind?.includes("nested") ? (
      // tables with details that hold a table: each of the two as wide as its place, or wider
      [false, true].flatMap((wide) =>
        [undefined, "wide" as const].map((inner) => (
          <Orders
            scene={{ place: props.scene.place, kind: detailsKind(props.scene.kind), wide, inner, open: "A-100", rows: 12 }}
            label={`${wide ? "wide" : "fits"} around ${inner ?? "fits"}`}
          />
        )),
      )
    ) : (
      <Orders scene={props.scene} label="Orders" />
    )}
    {props.scene.two ? <Orders scene={props.scene} label="Returns" /> : undefined}
  </>
);

const Wrapped = (props: { depth: number; style?: JSX.CSSProperties; children: JSX.Element }): JSX.Element => (
  <div style={props.style}>{props.depth > 1 ? <Wrapped {...props} depth={props.depth - 1} /> : props.children}</div>
);

const Above = () => (
  <>
    <Notice tone="warn">The stock was last counted on Monday.</Notice>
    <Tiles variant="card" items={["Open", "Packed", "Sent"].map((title) => ({ icon: "package", title, meta: "12 orders" }))} />
  </>
);

const Below = () => (
  <Section title="History">
    <For each={Array.from({ length: 30 }, (_, index) => index)}>{(index) => <Row lines={[`Entry ${index + 1}`, "Changed"]} />}</For>
  </Section>
);

const tabs = () => (
  <Tabs
    label="Views"
    items={[
      { label: "Orders", current: true },
      { label: "Returns", href: "#returns" },
    ]}
  />
);

const RecordPage = (props: { children: JSX.Element }) => (
  <Workspace>
    <Pane
      detail
      headScrolls
      label="Customer"
      back={{ label: "Customers", href: "#customers" }}
      head={<RecordHead name="Northwind Studio" meta="Customer since 2021" facts={[{ label: "Open", value: "3 orders" }]} tabs={tabs()} />}
    >
      {props.children}
    </Pane>
  </Workspace>
);

/** A record whose head scrolls away with the rows on the phone, as its column begins with a large table. */
const AwayPane = (props: { children: JSX.Element }) => (
  <Pane
    detail
    label="Customer"
    back={{ label: "Customers", href: "#customers" }}
    head={<RecordHead name="Northwind Studio" meta="Customer since 2021" facts={[{ label: "Open", value: "3 orders" }]} tabs={tabs()} />}
  >
    <Table
      label="Parts"
      sticky
      phone={(row) => ({ lines: [row.customer, row.id] })}
      rows={orders(12)}
      rowKey={(row) => row.id}
      columns={columns(false)}
    />
    <Section title="Open orders">{props.children}</Section>
    <Below />
  </Pane>
);

export function HeadingsFixture(scene: HeadingsScene) {
  const page = (children: () => JSX.Element) => (
    <Workspace>
      <Pane label="Orders" head={<Bar start={tabs()} />} status={<Bar start={<Text>Search and filters</Text>} />}>
        {children()}
      </Pane>
    </Workspace>
  );
  const tables = () => <Tables scene={scene} />;
  const split = (children: () => JSX.Element) =>
    page(() => (
      <>
        <Notice tone="note">Two columns that scroll as one page.</Notice>
        <Pane.Split>
          <Pane label="Lines">{children()}</Pane>
          <Pane label="Facts" side width={{ min: 200, default: 260 }}>
            <Below />
          </Pane>
        </Pane.Split>
      </>
    ));
  return (
    <Switch
      fallback={page(() => (
        <>
          {tables()}
          <Below />
        </>
      ))}
    >
      <Match when={scene.place === "wrapper"}>
        {page(() => (
          <>
            <Wrapped depth={1}>{tables()}</Wrapped>
            <Below />
          </>
        ))}
      </Match>
      <Match when={scene.place === "wrappers"}>
        {page(() => (
          <>
            <Wrapped depth={3} style={{ padding: "8px" }}>
              {tables()}
            </Wrapped>
            <Below />
          </>
        ))}
      </Match>
      <Match when={scene.place === "contents"}>
        {page(() => (
          <Wrapped depth={1} style={{ display: "contents" }}>
            {tables()}
          </Wrapped>
        ))}
      </Match>
      <Match when={scene.place === "section"}>
        {page(() => (
          <>
            <Section title="Open orders">{tables()}</Section>
            <Below />
          </>
        ))}
      </Match>
      <Match when={scene.place === "sections"}>
        {page(() => (
          <>
            <Section title="This year">
              <Section title="Open orders" level={3}>
                {tables()}
              </Section>
            </Section>
            <Below />
          </>
        ))}
      </Match>
      <Match when={scene.place === "below"}>
        {page(() => (
          <>
            <Above />
            <Wrapped depth={1}>{tables()}</Wrapped>
            <Below />
          </>
        ))}
      </Match>
      <Match when={scene.place === "island"}>
        {page(() => (
          <>
            <Dynamic component="solid-island" style={{ display: "contents" }}>
              <Wrapped depth={1}>{tables()}</Wrapped>
            </Dynamic>
            <Below />
          </>
        ))}
      </Match>
      <Match when={scene.place === "canvas"}>
        {page(() => (
          <>
            <Canvas label="Stock">
              <Wrapped depth={1}>{tables()}</Wrapped>
            </Canvas>
            <Below />
          </>
        ))}
      </Match>
      <Match when={scene.place === "split"}>{split(tables)}</Match>
      <Match when={scene.place === "split wrapper"}>
        {split(() => (
          <Wrapped depth={1}>{tables()}</Wrapped>
        ))}
      </Match>
      <Match when={scene.place === "head"}>
        <RecordPage>
          {tables()}
          <Below />
        </RecordPage>
      </Match>
      <Match when={scene.place === "head wrapper"}>
        <RecordPage>
          <Wrapped depth={1}>{tables()}</Wrapped>
          <Below />
        </RecordPage>
      </Match>
      <Match when={scene.place === "head area"}>
        <RecordPage>
          <Wrapped depth={1} style={{ height: "300px", "overflow-y": "auto", "padding-top": `${scene.pad ?? 0}px`, flex: "none" }}>
            {tables()}
          </Wrapped>
          <Below />
        </RecordPage>
      </Match>
      <Match when={scene.place === "center"}>
        <Workspace>
          <Pane label="Orders" center>
            <Section title="Open orders">{tables()}</Section>
            <Below />
          </Pane>
        </Workspace>
      </Match>
      <Match when={scene.place === "center area"}>
        <Workspace>
          <Pane label="Orders" center>
            <Wrapped depth={1} style={{ height: "300px", "overflow-y": "auto", "padding-top": `${scene.pad ?? 0}px` }}>
              {tables()}
            </Wrapped>
            <Below />
          </Pane>
        </Workspace>
      </Match>
      <Match when={scene.place === "away"}>
        <Workspace>
          <AwayPane>{tables()}</AwayPane>
        </Workspace>
      </Match>
      <Match when={scene.place === "away detail"}>
        <Workspace>
          <Pane.Split>
            <Pane label="Customers">
              <Below />
            </Pane>
            <AwayPane>{tables()}</AwayPane>
          </Pane.Split>
        </Workspace>
      </Match>
      <Match when={scene.place === "bar"}>
        {page(() => (
          <>
            {/* a bar of the column that stays or scrolls away, as the test asks it to */}
            <div data-test-bar="" style={{ height: "48px", flex: "none", background: "white", "z-index": 1 }}>
              <span>Search in the column</span>
            </div>
            <Wrapped depth={1}>{tables()}</Wrapped>
            <Below />
          </>
        ))}
      </Match>
      <Match when={scene.place === "card"}>
        {page(() => (
          <>
            <Group title="Delivery 12">{tables()}</Group>
            <Below />
          </>
        ))}
      </Match>
      <Match when={scene.place === "area"}>
        {page(() => (
          <>
            <Wrapped depth={1} style={{ height: "300px", "overflow-y": "auto", "padding-top": `${scene.pad ?? 0}px` }}>
              {tables()}
            </Wrapped>
            <Below />
          </>
        ))}
      </Match>
      <Match when={scene.place === "padded area"}>
        {page(() => (
          <>
            <Wrapped depth={1} style={{ height: "300px", "overflow-y": "auto", padding: `${scene.pad ?? 12}px` }}>
              {tables()}
            </Wrapped>
            <Below />
          </>
        ))}
      </Match>
      <Match when={scene.place === "dialog"}>
        <>
          {page(() => (
            <Below />
          ))}
          <Dialog title="Orders" open onOpenChange={() => {}} foot={null} wide>
            {tables()}
          </Dialog>
        </>
      </Match>
    </Switch>
  );
}
