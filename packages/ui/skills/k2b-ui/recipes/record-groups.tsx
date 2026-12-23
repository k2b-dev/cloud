// Recipe: a record tab with groups. A Band in a tone carries the one statement of the tab; one Section for the area;
// one Group per thing that belongs together (here a delivery). A finished one is folded to its head. Inside a group: a
// sentence, its way, a table, facts; no lines, no nesting.
import {
  Band,
  Bar,
  Button,
  Chip,
  Empty,
  Facts,
  Failed,
  Group,
  Illustration,
  Loading,
  Pane,
  Progress,
  RecordHead,
  Section,
  Steps,
  Table,
  Tabs,
  Text,
  Workspace,
} from "@k2b/ui/v2";

type Settlement = { day: string; items: string; when: string; workday: number; amount: string; estimate: boolean };

const settlements: Settlement[] = [
  { day: "15 Nov", items: "10 devices", when: "15 Dec", workday: 5, amount: "€180.00", estimate: true },
  { day: "24 Nov", items: "8 devices", when: "15 Jan", workday: 0, amount: "open", estimate: false },
];

// `empty`: a customer without a delivery yet; `loading` and `failed`: the deliveries of this tab. `ways`: the older
// deliveries show their ways too: one paid out in part, its settlement a link; one the customer cancelled.
type Props = { empty?: boolean; loading?: boolean; failed?: boolean; ways?: boolean };

export default function CustomerDeliveries(props: Props) {
  const ready = !props.empty && !props.loading && !props.failed;
  return (
    <Workspace
      head={
        <Bar
          start={
            <RecordHead
              name="Leonie Sommer"
              avatar={{ name: "Leonie Sommer", color: "#1d4ed8" }}
              ids={[{ label: "Customer", value: "C1042" }]}
            />
          }
          end={
            <Button variant="primary" floats icon="plus">
              Service request
            </Button>
          }
        />
      }
      primary={{ label: "Service request", icon: "plus" }}
    >
      <Pane
        label="Customer record"
        head={
          <Tabs
            label="Sections"
            items={[
              { label: "Overview", icon: "layout-grid", href: "#" },
              { label: "Service requests", icon: "package", count: ready ? 3 : undefined, current: true },
            ]}
          />
        }
      >
        {/* One statement that stands out in the column: a band in a tone, not a message with a title and deeds. */}
        {ready && (
          <Band tone="note">
            <Text type="body" weight="strong">
              The next bill is due on 15 Dec.
            </Text>
            <Text>Estimated €180.00 for 10 devices.</Text>
          </Band>
        )}
        <Section
          title="Service requests"
          count={ready ? 3 : undefined}
          actions={[{ label: "Date", icon: "package-export" }]}
          summary={ready ? "18 devices in use, 10 set up." : undefined}
        >
          {props.failed ? (
            <Failed text="The service requests could not be loaded. The record stays open." onRetry={() => location.reload()} />
          ) : props.loading ? (
            <Loading rows={3} lines={2} />
          ) : props.empty ? (
            <Empty
              illustration={<Illustration name="welcome" />}
              text="No service requests yet."
              action={{ label: "Add service request", icon: "plus" }}
            />
          ) : (
            <>
              <Group
                icon="package"
                title="SR-2611-00009"
                count={18}
                meta="created on 3 Nov · portal"
                state={<Chip yours>Your turn</Chip>}
                actions={[{ label: "Open" }]}
              >
                <Text type="body" weight="strong">
                  10 devices are set up.
                </Text>
                <Steps
                  label="Service request progress"
                  items={[
                    { label: "Recorded", meta: "3 Nov", state: "done" },
                    { label: "Active", meta: "10 of 18 set up", state: "now" },
                    { label: "Billed", state: "next" },
                    { label: "Paid", state: "next" },
                  ]}
                />
                <Table
                  label="Billing"
                  rows={settlements}
                  columns={[
                    { title: "Service day", cell: (row) => ({ lines: [row.day, row.items] }) },
                    {
                      title: "Billing",
                      cell: (row) => ({
                        lines: [row.when, <Progress value={row.workday} of={22} label={`Working day ${row.workday} of 22`} />],
                      }),
                    },
                    { title: "Cost", align: "end", cell: (row) => ({ lines: [row.amount, row.estimate ? "estimated" : ""] }) },
                  ]}
                />
                <Facts
                  inline
                  items={[
                    { label: "Sharing", value: <Text href="/receipts/ap-2611-00009">AP-2611-00009</Text> },
                    { label: "Contract", value: <Text href="/contracts/ct-2610-00031">CT-2610-00031</Text> },
                  ]}
                  end={
                    <Button variant="text" icon="printer">
                      Print
                    </Button>
                  }
                />
              </Group>
              <Group
                icon="package"
                title="SR-2610-00031"
                count={6}
                meta="created on 14 Oct"
                state={
                  <Chip status="warn" quiet>
                    Waiting for update
                  </Chip>
                }
              >
                <Text>2 devices need an update by 12 Dec.</Text>
                {props.ways && (
                  <Steps
                    label="Service request progress"
                    items={[
                      { label: "Recorded", meta: "14 Oct", state: "done" },
                      // the settlement is a document of its own: its number opens it
                      { label: "Billed", meta: "BI-2611-00004", href: "/settlements/bi-2611-00004", state: "done" },
                      { label: "Paid", meta: "312.00 of €412.00", state: "partial" },
                      { label: "Updated", state: "next" },
                    ]}
                  />
                )}
              </Group>
              {props.ways && (
                <Group
                  icon="package"
                  title="SR-2608-00012"
                  count={3}
                  meta="created on 28 Aug"
                  state={
                    <Chip status="neutral" quiet>
                      Cancelled
                    </Chip>
                  }
                >
                  {/* the way ends where it stopped: the steps it never reaches are left out */}
                  <Steps
                    label="Service request progress"
                    items={[
                      { label: "Recorded", meta: "28 Aug", state: "done" },
                      { label: "Installation", state: "ended", reason: "Cancelled by the customer on 2 Sep" },
                    ]}
                  />
                </Group>
              )}
              <Group
                icon="package"
                title="SR-2609-00017"
                folded
                state={
                  // done is quiet: a grey dot and its word, no green
                  <Chip status="neutral" quiet>
                    Paid
                  </Chip>
                }
              />
            </>
          )}
        </Section>
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  empty: () => <CustomerDeliveries empty />,
  loading: () => <CustomerDeliveries loading />,
  failed: () => <CustomerDeliveries failed />,
  ways: () => <CustomerDeliveries ways />,
};
