// Recipe: the frame of an app. A sidebar with the app's places, a head with the views as tabs and the one main action,
// a list with its status row beside the open entry. Where the sidebar does not fit beside the columns (a narrow window), it
// becomes a drawer behind a button at the start of the head. On the phone the list is the page; an open entry is a page
// of its own with one way back to the list.
import {
  Bar,
  Button,
  Chip,
  Empty,
  Facts,
  Failed,
  Illustration,
  Inline,
  List,
  Loading,
  Nav,
  Pane,
  Row,
  Section,
  StatusRow,
  Tabs,
  Text,
  Workspace,
} from "@k2b/ui/v2";

type Order = { id: string; number: string; customer: string; work: string; due: string; state: "ok" | "warn" | "bad" };

const orders: Order[] = [
  { id: "a1", number: "WO-2611-0118", customer: "Aaltonen Joinery", work: "Circular saw, replace bearing", due: "today", state: "bad" },
  { id: "a2", number: "WO-2611-0121", customer: "Oswald family", work: "Lawnmower, service", due: "28 Nov", state: "warn" },
  { id: "a3", number: "WO-2611-0124", customer: "Dr Lindner's practice", work: "Backup power, test", due: "2 Dec", state: "ok" },
  { id: "a4", number: "WO-2611-0127", customer: "Meadowvale Utilities", work: "Pump P3, seal", due: "4 Dec", state: "ok" },
];
const stateLabel = { ok: "On schedule", warn: "Waiting for parts", bad: "Overdue" } as const;

type Props = { rows?: Order[]; open?: string | null; loading?: boolean; failed?: boolean };

export default function WorkshopOrders(props: Props) {
  const rows = props.rows ?? orders;
  const ready = !props.loading && !props.failed;
  // What is open comes from the address (here "#a2"); without an open entry the detail is not rendered at all.
  const open = ready && props.open !== null ? rows.find((order) => order.id === (props.open ?? "a2")) : undefined;
  return (
    <Workspace
      // a detail of at least 440 px opens beside the list; the frame keeps its room, so the sidebar does not jump between
      // column and drawer (in a window of 1024 px it is a drawer)
      detail={440}
      sidebarLabel="Sidebar width"
      sidebar={
        <Nav
          primary={{ label: "New order", icon: "plus", href: "#new" }}
          title="Workshop"
          icon="tool"
          groups={[
            {
              items: [
                { label: "Orders", icon: "clipboard-list", current: true, count: rows.length, href: "#orders" },
                { label: "Appointments", icon: "calendar", count: 3, dot: "warn", href: "#appointments" },
                { label: "Customers", hint: "Contacts and their orders", icon: "users", href: "#customers" },
              ],
            },
            {
              label: "Warehouse",
              action: { label: "New warehouse", icon: "plus" },
              items: [
                { label: "Hall 1", icon: "building-warehouse", href: "#hall-1" },
                { label: "Van", icon: "truck", href: "#van" },
                {
                  label: "More",
                  hint: "Closed and deleted entries",
                  items: [
                    { label: "Archive", icon: "archive", href: "#archive" },
                    { label: "Bin", icon: "trash", href: "#trash" },
                  ],
                },
              ],
            },
          ]}
          foot={[{ label: "Settings", icon: "settings", href: "#settings" }]}
        />
      }
      head={
        <Bar
          start={
            <Tabs
              label="Views"
              items={[
                { label: "Open", count: rows.length, current: true, href: "#open" },
                { label: "This week", count: 2, href: "#this-week" },
                { label: "Done", href: "#done" },
                {
                  label: "More",
                  count: 3,
                  menu: [
                    { label: "Waiting for parts", href: "#waiting" },
                    { label: "Warranty", href: "#warranty" },
                    { label: "Unscheduled", href: "#no-date" },
                  ],
                },
              ]}
            />
          }
        />
      }
      primary={{ label: "New order", icon: "plus", href: "#new" }}
    >
      <Pane.Split>
        <Pane
          label="Orders"
          width={{ min: 360, default: 400 }}
          scrollKey="workshop-orders"
          status={
            <StatusRow
              lead={ready ? `${rows.length} open` : "Open orders"}
              // one fact in a 400 px column: the later ones would give way, whole
              facts={ready && rows.length > 0 ? [{ value: 1, after: "overdue" }] : []}
              filters={
                <Button variant="ghost" icon="filter" menu>
                  All technicians
                </Button>
              }
            />
          }
        >
          {props.failed ? (
            <Failed text="Orders could not be loaded. Your view and filters are kept." onRetry={() => location.reload()} />
          ) : props.loading ? (
            <Loading rows={4} lines={2} />
          ) : rows.length === 0 ? (
            <Empty
              illustration={<Illustration name="done" />}
              text="No open orders."
              action={{ label: "Create order", icon: "plus", href: "#new" }}
            />
          ) : (
            <List label="Open orders">
              {rows.map((order) => (
                <Row
                  icon="tool"
                  lines={[order.customer, `${order.number} · ${order.work}`]}
                  time={order.due}
                  current={order.id === open?.id}
                  href={`#${order.id}`}
                />
              ))}
            </List>
          )}
        </Pane>
        {open && (
          <Pane
            detail
            label={open.customer}
            // the one way back on the phone: the list's address without the open entry
            back={{ label: "Open", href: "#open" }}
            head={
              <Bar
                start={<Text type="lead">{open.customer}</Text>}
                end={
                  <>
                    <Button icon="pencil" href={`#${open.id}/edit`}>
                      Edit
                    </Button>
                    <Button variant="ghost" icon="x" label="Close" href="#open" closes />
                  </>
                }
              />
            }
            status={
              <Bar
                start={
                  <Inline>
                    <Chip status={open.state}>{stateLabel[open.state]}</Chip>
                    <Text type="meta">due {open.due}</Text>
                  </Inline>
                }
              />
            }
          >
            <Section title="Order">
              <Facts
                items={[
                  { label: "Number", value: open.number, copy: open.number },
                  { label: "Work", value: open.work },
                  { label: "Technician", value: <Text href="/people/jonas">Jonas Wehrle</Text> },
                ]}
              />
            </Section>
            <Section title="History" count={2} more={{ label: "Full history", href: `/orders/${open.id}/history`, forward: true }}>
              <Row icon="package" lines={["Spare part ordered", "Delivery on 27 Nov"]} time="yesterday" />
              <Row icon="message" lines={["Customer informed", "by phone"]} time="Mon" />
            </Section>
          </Pane>
        )}
      </Pane.Split>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  closed: () => <WorkshopOrders open={null} />,
  empty: () => <WorkshopOrders rows={[]} />,
  loading: () => <WorkshopOrders loading />,
  failed: () => <WorkshopOrders failed />,
};
