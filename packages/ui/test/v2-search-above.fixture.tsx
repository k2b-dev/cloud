import { navigate } from "@k2b/ssr/nav";
import { createSignal, For, type JSX, onMount, Show } from "solid-js";
import { LocaleProvider } from "../src/intl/locale";
import {
  Bar,
  Canvas,
  Empty,
  Figures,
  FilterBar,
  Input,
  Notice,
  Pane,
  Pending,
  Row,
  Section,
  StatusRow,
  Table,
  Tabs,
  VirtualList,
  Workspace,
} from "../src/v2";
import type { RowsHandle } from "../src/v2/behavior/virtual";
import { defineListQuery, field } from "../src/v2/list-query";

export type SearchAboveScene = {
  /** The address of the page: its filters are the state of the list on the server and in the browser. */
  address: string;
  /** How many tiles stand above the search. */
  tiles?: number;
  /** A table with its column headings (the default), a list in groups, whose heads stick, a table in a section, or a
   * table that the application draws itself. `heads`: the groups under column headings that the application draws.
   * `table-groups`: the table in groups. `rows`: the list without them. */
  list?: "table" | "table-groups" | "rows" | "groups" | "heads" | "section" | "drawing";
  /** How many orders a group of `table-groups` holds: 100, if nothing is said. */
  perGroup?: number;
  /** The list opens at this order. */
  initialKey?: string;
  /** The page opens with a filter that a person did not set: the orders of 2026. */
  preset?: boolean;
  /** The list keeps a place per search and filters, as the applications do. */
  placePerQuery?: boolean;
  rows?: number;
  /** Where the application hands over the bar: `Pane controls`, or `Pane status` as before there was such a place. */
  place?: "controls" | "status";
  /** The bar holds filters alone. */
  noSearch?: boolean;
  /** Figures of the filtered orders stand above the bar; they load with every filter (`figures` ends that). */
  figures?: boolean;
  /**
   * What stands above the bar is drawn from the filtered orders: a line per status gets shorter, a chart goes with any
   * filter, and the goals of one person exist only while that person is set.
   */
  drawn?: boolean;
  /**
   * The server answers every filter with a new page, as `swapPage` brings it, once the test calls `answer`. The page
   * shows the filter at once, or only with that answer.
   */
  swaps?: "at once" | "with the answer";
  /** A line with the count stands between the head and the column. A failed answer comes without it, as on some pages. */
  counted?: boolean;
};

declare global {
  interface Window {
    __searchAboveScene: SearchAboveScene;
    __searchAbove: {
      tiles: (count: number) => void;
      problem: (on: boolean) => void;
      set: (key: "year" | "owner" | "status", value?: string) => void;
      reveal: (number: string) => boolean;
      figures: (result: "ready" | "failed") => void;
      answer: (failed?: boolean) => void;
    };
  }
}

const only = (label: string, options: [string, string][]) =>
  field.choice({ label, multiple: false, options: options.map(([value, label]) => ({ value, label })) });

// Every order is of 2026, of Mira and in the north. So these filters change no row, and a row that moves is the fault of
// the search above it.
const query = defineListQuery({
  key: "orders",
  sort: { fixed: { field: "number", direction: "asc", label: "Number" } },
  search: { label: "Search orders" },
  fields: {
    year: only("Year of the invoice", [["2026", "2026"]]),
    owner: only("Person responsible", [["mira", "Mira Oswald"]]),
    place: only("Place of delivery", [["north", "Northern warehouse"]]),
    status: only("Status", [
      ["open", "Open"],
      ["done", "Done"],
    ]),
  },
});

const allOrders = Array.from({ length: 5000 }, (_, index) => ({
  number: `A-${String(index + 1).padStart(4, "0")}`,
  status: index % 2 ? "done" : "open",
}));

const tile = (index: number) => ({ mark: { icon: "tool" }, label: `Task ${index + 1}`, count: index + 2, detail: "In the workshop" });

export function SearchAbove(props: SearchAboveScene) {
  const [page, setPage] = createSignal({ address: props.address, failed: false });
  return (
    <Show when={page()} keyed>
      {(shown) => (
        <Orders {...props} address={shown.address} failed={shown.failed} answer={(address, failed) => setPage({ address, failed })} />
      )}
    </Show>
  );
}

function Orders(props: SearchAboveScene & { failed: boolean; answer: (address: string, failed: boolean) => void }) {
  const orders = allOrders.slice(0, props.rows);
  const base = props.preset ? (query.set(query.reset(), "year", "2026") ?? query.reset()) : undefined;
  const start = new URL(props.address, "https://search.test").searchParams;
  const [state, setState] = createSignal(base && !start.size ? base : query.parse(start).state);
  /** The filters whose orders the page holds: of the server's last answer, or those that are set. */
  const answered = state();
  const listed = () => (props.swaps ? answered : state());
  let asked = answered;
  const [tiles, setTiles] = createSignal(props.tiles ?? 0);
  const [problem, setProblem] = createSignal(false);
  const rows = () => {
    const word = listed().search?.toLowerCase() ?? "";
    const status = listed().filters.status;
    return orders.filter((order) => order.number.toLowerCase().includes(word) && (!status || order.status === status));
  };
  const [figures, setFigures] = createSignal<"loading" | "ready" | "failed">("ready");
  const change = (next: ReturnType<typeof state>) => {
    if (props.figures) setFigures("loading");
    asked = next;
    if (props.swaps !== "with the answer") setState(next);
  };
  // as a filter set in the bar: an entry of the history, so Back takes it away again
  const pressTile = () => {
    const next = query.set(state(), "owner", "mira") ?? state();
    navigate(`/orders?${query.serialize(next)}`, { scroll: "manual", viewTransition: false });
    change(next);
  };
  const groupOf = (order: { number: string }) => {
    const key = props.perGroup ? `Group ${Math.ceil(Number(order.number.slice(2)) / props.perGroup)}` : order.number.slice(0, 4);
    return { key, label: `${key}…` };
  };
  const restoreKey = () => (props.placePerQuery ? `orders:${query.serialize(state())}` : "orders");
  let handle: RowsHandle | undefined;
  onMount(() => {
    window.__searchAbove = {
      tiles: setTiles,
      problem: setProblem,
      figures: setFigures,
      answer: (failed = false) => props.answer(`/orders?${query.serialize(asked)}`, failed),
      set: (key, value) => {
        asked = value === undefined ? query.clear(state(), key) : (query.set(state(), key, value) ?? state());
        setState(asked);
      },
      reveal: (number) => handle?.reveal(number) ?? false,
    };
  });
  const word = (): JSX.Element => (
    <Input
      type="search"
      icon="search"
      label="Search orders"
      placeholder="Search orders"
      value={state().search ?? ""}
      onInput={(word) => change(query.set(state(), "q", word) ?? state())}
    />
  );
  const bar = (): JSX.Element => (
    <Show
      when={props.noSearch}
      fallback={
        <FilterBar
          statements="below"
          history={props.preset ? "manual" : "push"}
          query={query}
          state={state()}
          base={base}
          onChange={change}
          search={word()}
          results={`${rows().length} orders`}
        />
      }
    >
      <FilterBar
        history={props.preset ? "manual" : "push"}
        query={query}
        state={state()}
        base={base}
        onChange={change}
        results={`${rows().length} orders`}
      />
    </Show>
  );
  const old = {
    get status() {
      return bar();
    },
  };
  const own = {
    get status() {
      return props.counted && !props.failed ? <StatusRow lead={`${rows().length} orders`} /> : undefined;
    },
    get controls() {
      return bar();
    },
  };
  return (
    <LocaleProvider locale="en">
      <Workspace>
        <Pane
          label="Orders"
          scrollKey="orders"
          head={<Bar start={<Tabs label="Views" items={[{ label: "Orders", href: "/orders", current: true }]} />} />}
          above={
            <>
              <Show when={problem()}>
                <Notice tone="bad">The totals could not be loaded.</Notice>
              </Show>
              <Show when={props.figures}>
                <Figures
                  label="Orders"
                  loading={figures() === "loading"}
                  value={figures() === "failed" ? "–" : rows().length}
                  meta={figures() === "failed" ? "The total could not be loaded." : "In all warehouses"}
                />
              </Show>
              <Show when={props.drawn}>
                <Canvas label="Orders by status">
                  <For each={[...new Set(rows().map((order) => order.status))]}>
                    {(status) => <div style={{ height: "90px" }}>{status}</div>}
                  </For>
                </Canvas>
                <Show when={listed().filters.owner === undefined && listed().filters.year === undefined}>
                  <Canvas label="Orders by day" height={160}>
                    <div>Chart</div>
                  </Canvas>
                </Show>
                <Show when={listed().filters.owner !== undefined}>
                  <Canvas label="Goals" height={240}>
                    <div>Goals</div>
                  </Canvas>
                </Show>
              </Show>
              <Pending
                label="Upcoming work"
                items={Array.from({ length: tiles() }, (_, index) => ({
                  ...tile(index),
                  // the first tile sets a filter, as the tiles of the recipe do
                  ...(index === 0 && {
                    current: state().filters.owner === "mira",
                    onOpen: pressTile,
                  }),
                }))}
              />
            </>
          }
          {...(props.place === "status" ? old : own)}
        >
          <Show
            when={rows().length > 0 && !props.failed}
            fallback={<Empty fill text={props.failed ? "The orders did not load." : "No orders match."} />}
          >
            <Show when={props.list === "drawing"}>
              <Canvas label="Orders">
                <table id="drawing" style={{ "border-spacing": 0 }}>
                  <thead>
                    <tr>
                      <th style={{ position: "sticky", top: "var(--k2-table-offset, 0px)", height: "34px", background: "white" }}>
                        Number
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={rows().slice(0, 60)}>
                      {(order) => (
                        <tr>
                          <td style={{ height: "34px" }}>{order.number}</td>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </Canvas>
            </Show>
            <Show when={props.list === "section"}>
              <Section title="Latest orders">
                <Table
                  label="Latest orders"
                  rows={rows().slice(0, 60)}
                  rowKey={(order) => order.number}
                  columns={[
                    { title: "Number", width: { fixed: 160 }, cell: (order) => order.number },
                    { title: "Status", cell: (order) => order.status },
                  ]}
                />
              </Section>
            </Show>
            <Show
              when={props.list === "rows" || props.list === "groups" || props.list === "heads"}
              fallback={
                <Table
                  ref={(rows) => {
                    handle = rows;
                  }}
                  label="Orders"
                  rows={rows()}
                  rowKey={(order) => order.number}
                  virtual={{ restoreKey: restoreKey(), initialKey: props.initialKey }}
                  group={
                    props.list === "table-groups" ? (order) => ({ key: groupOf(order).key, head: () => groupOf(order).label }) : undefined
                  }
                  open={(order) => ({ href: `/orders/${order.number}` })}
                  phone={(order) => ({ lines: [order.number, order.status] })}
                  columns={[
                    { title: "Number", width: { fixed: 160 }, cell: (order) => order.number },
                    { title: "Status", cell: (order) => order.status },
                  ]}
                />
              }
            >
              <VirtualList
                ref={(rows) => {
                  handle = rows;
                }}
                head={props.list === "heads" ? <div class="app-heads">Number</div> : undefined}
                label="Orders"
                items={rows()}
                rowKey={(order) => order.number}
                restoreKey={restoreKey()}
                initialKey={props.initialKey}
                group={props.list === "rows" ? undefined : groupOf}
                row={(order) => <Row lines={[order().number]} href={`/orders/${order().number}`} />}
              />
            </Show>
          </Show>
        </Pane>
      </Workspace>
    </LocaleProvider>
  );
}
