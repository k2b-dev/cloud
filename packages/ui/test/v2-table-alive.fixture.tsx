import { For, type JSX, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Button, Input, Pane, Row, Section, Table, Workspace } from "../src/v2";

/**
 * Pages whose tables come alive (src/v2/table-alive.browser.test.ts). All names are invented. `island` says what the
 * browser draws again: the whole `screen`, or each `table` alone in a page that stays as the server sent it.
 */
export type AliveScene = {
  island: "screen" | "table";
  /** The rows of each table. */
  rows: number;
  tables?: number;
  /** The tables stand in a column of this width beside the main one. */
  column?: number;
  /** The tables stand in a part that is not in view at first. */
  hidden?: "tab" | "dialog";
  /** A search stands above the table in its column. */
  search?: boolean;
  /** Each row has a shortcut, a menu and details that unfold. */
  deeds?: boolean;
};
export type OrdersProps = { rows: number; at: number; deeds?: boolean };

const customers = ["Northwind Studio", "Blue Harbor Books", "Maple and Stone"];

/** One table of orders, drawn again alone where it has an island of its own. */
export const Orders = (props: OrdersProps) => (
  <Table
    label={`Orders ${props.at}`}
    rows={Array.from({ length: props.rows }, (_, index) => ({
      id: `${props.at}-${index + 1}`,
      customer: customers[index % 3] ?? "",
      amount: `${(index + 1) * 12} €`,
    }))}
    rowKey={(row) => row.id}
    open={(row) => ({ href: `/orders/${row.id}` })}
    columns={[
      { title: "Order", cell: (row) => `Order ${row.id}` },
      { title: "Customer", cell: (row) => row.customer },
      { title: "Amount", align: "end", cell: (row) => row.amount },
    ]}
    phone={(row) => ({ lines: [`Order ${row.id}`, row.customer], time: row.amount })}
    rowAction={props.deeds ? (row) => ({ label: `Mark ${row.id}`, icon: "flag", onClick: () => {} }) : undefined}
    menu={props.deeds ? () => [{ label: "Rename", icon: "pencil", onClick: () => {} }] : undefined}
    expand={props.deeds ? { content: (row) => `Details of ${row.id}` } : undefined}
  />
);

const Island = (props: { of: AliveScene["island"]; scene: AliveScene; children: JSX.Element }) => (
  <Show when={props.scene.island === props.of} fallback={props.children}>
    <Dynamic component="solid-island" data-id={props.of}>
      {props.children}
    </Dynamic>
  </Show>
);

/** What an island of the whole screen draws. */
export const Screen = (scene: AliveScene) => {
  const tables = () => (
    <For each={Array.from({ length: scene.tables ?? 1 }, (_, index) => index + 1)}>
      {(at) => (
        <Island of="table" scene={scene}>
          <Orders rows={scene.rows} at={at} deeds={scene.deeds} />
        </Island>
      )}
    </For>
  );
  return (
    <Workspace>
      <Pane
        label="Orders"
        scrollKey="orders"
        width={scene.column ? { min: scene.column, default: scene.column } : undefined}
        status={scene.search ? <Input type="search" label="Search orders" value="" onInput={() => {}} /> : undefined}
      >
        <Show when={scene.hidden} fallback={tables()}>
          <Show
            when={scene.hidden === "dialog"}
            fallback={
              <div data-hidden="" style={{ display: "none" }}>
                {tables()}
              </div>
            }
          >
            <dialog data-hidden="">
              <div class="k2-pane" style={{ width: "340px" }}>
                {tables()}
              </div>
            </dialog>
          </Show>
        </Show>
        <Section title="History" id="history">
          <Button href="/other">Other page</Button>
          <For each={Array.from({ length: 30 }, (_, index) => index + 1)}>{(at) => <Row lines={[`Entry ${at}`, "Changed"]} />}</For>
        </Section>
      </Pane>
      <Show when={scene.column}>
        <Pane label="Details">
          <Section title="Details">Nothing chosen</Section>
        </Pane>
      </Show>
    </Workspace>
  );
};

/** The page as the server sends it: what comes alive stands in its `solid-island`. */
export const Sent = (scene: AliveScene) => (
  <Island of="screen" scene={scene}>
    <Screen {...scene} />
  </Island>
);
