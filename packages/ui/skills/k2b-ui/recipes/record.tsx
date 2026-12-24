// Recipe: a record (customer file), first tab. RecordHead in the head bar, the record's areas as tabs over the pane,
// the main column beside a side column with the details. What needs a person comes first ("Coming up").
import {
  Bar,
  Button,
  Canvas,
  Cells,
  Chip,
  Digest,
  Empty,
  Facts,
  Failed,
  Illustration,
  Loading,
  Nav,
  Notice,
  Pane,
  RecordHead,
  Row,
  Section,
  Tabs,
  Text,
  Workspace,
} from "@k2b/ui/v2";

const area = { money: "#8e1b6f", deliveries: "#c2410c" };

// `empty`: a customer created today, with nothing yet; `loading` and `failed`: the history that loads on its own.
type Props = { empty?: boolean; loading?: boolean; failed?: boolean };

export default function CustomerOverview(props: Props) {
  const create = {
    label: "New",
    icon: "plus",
    items: [
      { label: "Service request", icon: "package", href: "?new=request" },
      { label: "Invoice", icon: "receipt", href: "?new=invoice" },
    ],
  };
  return (
    <Workspace
      sidebar={
        <Nav
          primary={create}
          title="Customers"
          icon="users"
          groups={[
            {
              items: [
                { label: "All customers", icon: "users", current: true },
                { label: "Recent", icon: "clock" },
              ],
            },
          ]}
        />
      }
      head={
        <Bar
          start={
            <RecordHead
              name="Leonie Sommer"
              avatar={{ name: "Leonie Sommer", color: "#1d4ed8" }}
              kinds={["Business"]}
              ids={[{ label: "Customer", value: "C1042", copy: true }]}
            />
          }
        />
      }
      primary={create}
    >
      <Pane
        label="Customer record"
        head={
          <Tabs
            label="Sections"
            items={[
              { label: "Overview", icon: "layout-grid", current: true },
              { label: "Service requests", icon: "package", href: "?view=requests", count: props.empty ? undefined : 4 },
              { label: "Invoices", icon: "currency-euro", href: "?view=invoices", count: props.empty ? undefined : 12 },
            ]}
          />
        }
      >
        {/* Note and key statements span both columns; the split below holds the main and the side column. */}
        <Notice tone="note" icon="pin" title="Note" meta="Ada Renz, 12 Nov" actions={[{ label: "Edit" }]}>
          Please call in the afternoon about maintenance. Schedule updates for Saturday.
        </Notice>
        <Cells>
          <Cells.Cell
            icon="currency-euro"
            color={area.money}
            label="Due today"
            value={props.empty ? "€0.00" : <Chip amount="in">€532.30</Chip>}
            meta={props.empty ? "nothing open" : "1 invoice open"}
          />
          <Cells.Cell
            icon="package"
            color={area.deliveries}
            label="Service requests"
            value={props.empty ? "none" : "2 active"}
            meta={props.empty ? undefined : "Billing on 15 Dec"}
          />
          <Cells.Cell
            icon="file-text"
            label="Contract"
            value={
              <Chip status="neutral" quiet>
                Valid
              </Chip>
            }
            meta="until 31 Dec 2027"
            href="/contracts/customer"
          />
        </Cells>
        <Pane.Split>
          <Pane label="Overview">
            <Section title="Upcoming" actions={[{ label: "Add to-do", icon: "plus" }]}>
              {props.empty ? (
                <Empty
                  illustration={<Illustration name="done" />}
                  title="Nothing due"
                  titleLevel={3}
                  text="Add a to-do to schedule a follow-up."
                />
              ) : (
                <>
                  <Row
                    yours
                    strong
                    icon="signature"
                    lines={["Signature pending", "AP-2611-00021 · since 18 Nov"]}
                    href="/approvals/pending"
                  />
                  <Row strong icon="packages" lines={["3 devices need an update", "by Friday"]} href="/devices/update" />
                </>
              )}
            </Section>
            {/* The history loads on its own: its states stand in this section, the rest of the record stays. */}
            <Section title="Activity">
              {props.failed ? (
                <Failed
                  illustration={<Illustration name="error" />}
                  title="Activity not loaded"
                  titleLevel={3}
                  text="{action} to see recent visits and payments."
                  onRetry={() => location.reload()}
                />
              ) : props.loading ? (
                <Loading rows={2} lines={2} lead="timeline" />
              ) : props.empty ? (
                <Empty
                  illustration={<Illustration name="welcome" />}
                  title="No activity yet"
                  titleLevel={3}
                  text="Service visits and payments appear here."
                />
              ) : (
                <Digest
                  timeline
                  activity={[
                    {
                      id: "visit",
                      icon: "package",
                      actor: null,
                      time: "Yesterday",
                      href: "/deliveries/sr-2611-00009",
                      text: "Service visit started",
                      detail: () => "8 devices are missing.",
                    },
                    {
                      id: "paid",
                      icon: "check",
                      actor: null,
                      time: "Last week",
                      href: "/deliveries/sr-2610-00031",
                      text: "Service invoice paid",
                    },
                  ]}
                />
              )}
            </Section>
          </Pane>
          <Pane side label="Details" width={{ min: 280, default: 360 }}>
            <Canvas label="Map of the address" height={176}>
              <svg
                viewBox="0 0 360 176"
                width="100%"
                height="100%"
                preserveAspectRatio="xMidYMid slice"
                style={{ display: "block" }}
                aria-hidden="true"
              >
                <rect width="360" height="176" style={{ fill: "var(--k2-n100)" }} />
                <rect x="228" y="16" width="96" height="60" rx="6" style={{ fill: "var(--k2-app-tint)" }} />
                <path d="M0 104h360M132 0v176M212 0 188 176" style={{ fill: "none", stroke: "var(--k2-surface)", "stroke-width": "12" }} />
                <circle cx="160" cy="84" r="8" style={{ fill: "var(--k2-app-text)", stroke: "var(--k2-surface)", "stroke-width": "3" }} />
              </svg>
            </Canvas>
            <Section
              title="Contact"
              actions={[{ label: "Change", icon: "pencil" }]}
              more={{ label: "All details", meta: "Location, team", href: "/customers/c1042/details" }}
            >
              <Facts
                items={[
                  {
                    label: "Phone",
                    value: <Text href="tel:+49305550142">+49 30 5550 142</Text>,
                    hint: "Standard",
                    copy: "+49 30 5550 142",
                  },
                  {
                    label: "Email",
                    value: <Text href="mailto:l.sommer@example.com">l.sommer@example.com</Text>,
                    copy: "l.sommer@example.com",
                  },
                  { label: "Language", value: "English" },
                  // the kind of the head stands here too: on the phone it gives way to the name
                  { label: "Customer type", value: "Business" },
                  // a ghost button that starts a value: its words on the text edge of the values above (`flush`)
                  {
                    label: "Power of attorney",
                    value: (
                      <Button variant="ghost" flush icon="upload">
                        Add file
                      </Button>
                    ),
                  },
                ]}
              />
            </Section>
          </Pane>
        </Pane.Split>
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  empty: () => <CustomerOverview empty />,
  loading: () => <CustomerOverview loading />,
  failed: () => <CustomerOverview failed />,
};
