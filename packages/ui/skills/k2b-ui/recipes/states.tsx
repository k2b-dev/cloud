// Recipe: the states of a list, each in the place where the rows stand, so the head and the status row never move.
// SSR supplies the initial rows: this recipe offers no first-paint loading scene. Nothing yet and nothing behind a
// filter are two different sentences with their own way out; data that failed to load offers "Try again" there.
// For later-load shapes and marks, see mockup/starter.html and references/look.md. A problem
// a person must fix is a Notice that names the deed; a connection that retries on its own says so in the status row; a
// fact about the place that is no warning is a neutral Notice.
import { Bar, Button, Chip, Done, Empty, Failed, Illustration, List, Nav, Notice, Pane, Row, StatusRow, Tabs, Workspace } from "@k2b/ui/v2";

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
  /** Only Tor 2 is shown: an empty list then says that the filter found nothing, not that nothing came. */
  filtered?: boolean;
  /** The scale at gate 2 does not answer: something a person must fix, while the list stays. */
  problem?: boolean;
  /** The live connection dropped and retries on its own. */
  reconnecting?: boolean;
  /** A fact about the place that is no warning: a neutral notice, grey, with a quiet sign. */
  notice?: boolean;
  /** The view of what is left to check, and every delivery is checked: nothing to do, a check and no words. */
  done?: boolean;
};

export default function IncomingGoods(props: Props) {
  const rows = () => (props.rows ?? deliveries).filter((row) => !props.filtered || row.place.startsWith("Gate 2"));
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
                { label: "Today", current: !props.done, href: "#today" },
                { label: "To check", current: props.done, href: "#check" },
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
          <StatusRow
            lead={props.failed ? "Today" : props.done ? "0 to check" : `${rows().length} arrived`}
            facts={
              props.done
                ? []
                : props.reconnecting
                  ? [{ value: "Connection lost", after: "· reconnecting …" }]
                  : [{ value: 1, after: "damaged" }]
            }
            filters={
              props.filtered ? (
                <Chip icon="filter" pressed href="#today">
                  Gate 2 only
                </Chip>
              ) : (
                <Button variant="ghost" icon="filter" menu>
                  All gates
                </Button>
              )
            }
          />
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
            The warehouse accepts no deliveries after 14:00 on 12 Dec. Gate 1 takes later arrivals on Monday.
          </Notice>
        )}
        {props.done ? (
          // nothing left to check: the check alone, in the middle of the free place; the last check led straight here
          <Done label="All deliveries are checked." />
        ) : props.failed ? (
          <Failed
            illustration={<Illustration name="error" />}
            title="The deliveries could not be loaded"
            text="Recorded deliveries stay saved. {action}?"
            retryLabel="Try again"
            onRetry={() => location.reload()}
          />
        ) : rows().length === 0 ? (
          props.filtered ? (
            <Empty
              illustration={<Illustration name="filter" />}
              title="No deliveries at Gate 2"
              text="You can {action}."
              inlineAction={{ label: "show all gates", href: "#today" }}
            />
          ) : (
            <Empty
              illustration={<Illustration name="welcome" />}
              title="Nothing has arrived today"
              text="You can {action} here."
              inlineAction={{ label: "record the first delivery", href: "#new" }}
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
                end={<Chip status={row.state}>{stateLabel[row.state]}</Chip>}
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
