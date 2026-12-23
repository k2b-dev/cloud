// Recipe: the states of a list, each in the place where the rows stand, so the head and the status row never move.
// SSR supplies the first rows. Keep the filter visible when nothing matches. A failed read offers a retry.
// For later-load shapes and marks, see mockup/starter.html and references/look.md. A problem
// a person must fix is a Notice that names the deed; a connection that retries on its own says so in the status row; a
// fact about the place that is no warning is a neutral Notice.
import {
  Bar,
  Chip,
  Done,
  Empty,
  Failed,
  FilterBar,
  Illustration,
  Input,
  List,
  Nav,
  Notice,
  Pane,
  Row,
  StatusRow,
  Tabs,
  Workspace,
} from "@k2b/ui/v2";

import { defineListQuery, field } from "@k2b/ui/v2/list-query";
import { createSignal } from "solid-js";

type Delivery = { id: string; supplier: string; place: string; time: string; state: "ok" | "warn" | "bad" };

const deliveries: Delivery[] = [
  { id: "GR-2611-081", supplier: "Northgate Paints", place: "Gate 1 · 6 drums", time: "07:50", state: "ok" },
  { id: "GR-2611-082", supplier: "Brandt Timber", place: "Gate 2 · 14 boards", time: "09:40", state: "warn" },
  { id: "GR-2611-083", supplier: "Kruger Fittings", place: "Gate 1 · 3 parcels", time: "10:15", state: "ok" },
  { id: "GR-2611-084", supplier: "Kraus Haulage", place: "Gate 2 · 1 pallet, damaged", time: "11:05", state: "bad" },
];
const stateLabel = { ok: "Checked", warn: "Waiting", bad: "Damaged" } as const;

type Props = {
  rows?: Delivery[];
  failed?: boolean;
  /** Only Gate 2 is shown: an empty list then says that the filter found nothing, not that nothing came. */
  filtered?: boolean;
  /** The scale at gate 2 does not answer: something a person must fix, while the list stays. */
  problem?: boolean;
  /** The live connection dropped and retries on its own. */
  reconnecting?: boolean;
  /** A fact about the place that is no warning: a neutral notice, grey, with a quiet sign. */
  notice?: boolean;
  /** The last delivery has been checked. */
  done?: boolean;
};

const query = defineListQuery({
  key: "deliveries",
  fields: {
    gate: field.choice({
      label: "Gate",
      options: [
        { value: "1", label: "Gate 1" },
        { value: "2", label: "Gate 2" },
      ],
    }),
  },
  search: { label: "Search deliveries" },
  sort: { options: { time: { label: "Arrival", directions: ["asc"] } }, default: { field: "time", direction: "asc" } },
});

export default function IncomingGoods(props: Props) {
  const [state, setState] = createSignal(query.parse(props.filtered ? "gate=2" : "").state);
  const rows = () => {
    const { filters, search } = state();
    return (props.rows ?? deliveries).filter(
      (row) =>
        (!filters.gate || filters.gate.some((gate) => row.place.startsWith("Gate " + gate))) &&
        (!search || row.supplier.toLowerCase().includes(search.toLowerCase())),
    );
  };
  return (
    <Workspace
      primary={{ label: "Record delivery", icon: "plus", href: "#new" }}
      sidebar={
        <Nav
          title="Warehouse"
          icon="building-warehouse"
          primary={{ label: "Record delivery", icon: "plus", href: "#new" }}
          groups={[
            {
              items: [
                { label: "Goods in", icon: "truck-delivery", current: true },
                { label: "Put-away", icon: "stack-2" },
              ],
            },
          ]}
        />
      }
      head={
        <Bar
          start={
            <Tabs
              label="Period"
              items={[
                { label: "Today", count: props.failed ? undefined : rows().length, current: !props.done, href: "#today" },
                { label: "To check", count: props.done ? 0 : undefined, current: props.done, href: "#check" },
                { label: "This week", href: "#week" },
              ]}
            />
          }
        />
      }
    >
      <Pane
        label="Goods in"
        status={
          <>
            {props.reconnecting && <StatusRow lead="Connection lost · reconnecting…" />}
            {!props.done && (
              <FilterBar
                query={query}
                state={state()}
                onChange={setState}
                history="manual"
                statements="below"
                sheetResults={props.failed ? undefined : rows().length + " deliveries"}
                resultsState={props.failed ? "error" : undefined}
                search={
                  <Input
                    type="search"
                    icon="search"
                    label="Search deliveries"
                    placeholder="Search deliveries"
                    value={state().search ?? ""}
                    onInput={(text) => {
                      const next = query.set(state(), "q", text);
                      if (next) setState(next);
                    }}
                  />
                }
              />
            )}
          </>
        }
      >
        {props.problem && (
          // the scale failed before the page loaded: the problem stands, so it is not announced as an alert on each visit
          <Notice
            tone="bad"
            announce={false}
            title="Scale at Gate 2 is not responding"
            actions={[{ label: "Check key", forward: true, href: "#scale" }]}
          >
            No weights have arrived since 10:20. Until it works again, enter weights for Gate 2 by hand.
          </Notice>
        )}
        {props.notice && (
          <Notice tone="neutral" title="Stocktake on Friday">
            The warehouse accepts no deliveries after 14:00. Gate 1 takes later arrivals on Monday.
          </Notice>
        )}
        {props.done ? (
          <Done label="All deliveries are checked." />
        ) : props.failed ? (
          <Failed
            illustration={<Illustration name="error" />}
            title="Deliveries not loaded"
            text="You can {action} to see today’s arrivals."
            retryLabel="try again"
            onRetry={() => location.reload()}
          />
        ) : rows().length === 0 ? (
          state().search ? (
            <Empty
              fill
              illustration={<Illustration name="search" />}
              title={`No matches for “${state().search}”`}
              text="You can {action} or enter another term."
              inlineAction={{ label: "clear the search", onClick: () => setState(query.set(state(), "q", "") ?? state()) }}
            />
          ) : state().filters.gate ? (
            <Empty
              fill
              illustration={<Illustration name="filter" />}
              title="No deliveries match these filters"
              text="You can {action} to see more results."
              inlineAction={{ label: "clear the filters", onClick: () => setState(query.clear(state(), "gate")) }}
            />
          ) : (
            <Empty
              fill
              illustration={<Illustration name="welcome" />}
              title="No deliveries today"
              text="You can {action} when the first truck arrives."
              inlineAction={{ label: "record a delivery", href: "#new" }}
            />
          )
        ) : (
          <List label="Today's deliveries">
            {rows().map((row) => (
              <Row
                icon="truck"
                lines={[row.supplier, row.place]}
                time={row.time}
                href={`#${row.id}`}
                end={
                  <Chip quiet status={row.state}>
                    {stateLabel[row.state]}
                  </Chip>
                }
              />
            ))}
          </List>
        )}
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  empty: () => <IncomingGoods rows={[]} />,
  filtered: () => <IncomingGoods rows={deliveries.filter((row) => row.place.startsWith("Gate 1"))} filtered />,
  failed: () => <IncomingGoods failed />,
  problem: () => <IncomingGoods problem />,
  reconnecting: () => <IncomingGoods reconnecting />,
  notice: () => <IncomingGoods notice />,
  done: () => <IncomingGoods done />,
};
