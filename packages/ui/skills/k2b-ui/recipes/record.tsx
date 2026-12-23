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
  return (
    <Workspace
      sidebar={
        <Nav
          title="Customers"
          icon="users"
          groups={[
            {
              items: [
                { label: "All customers", icon: "users", current: true, count: 412 },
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
          end={
            <Button variant="primary" floats icon="plus" menu>
              New
            </Button>
          }
        />
      }
      primary={{ label: "New", icon: "plus" }}
    >
      <Pane
        label="Customer record"
        head={
          <Tabs
            label="Sections"
            items={[
              { label: "Overview", icon: "layout-grid", current: true },
              // These targets are linked once by the overview cells below.
              { label: "Service requests", icon: "package", count: props.empty ? undefined : 4 },
              { label: "Invoices", icon: "currency-euro", count: props.empty ? undefined : 12 },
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
            href="#money"
          />
          <Cells.Cell
            icon="package"
            color={area.deliveries}
            label="Service requests"
            value={props.empty ? "none" : "2 active"}
            meta={props.empty ? undefined : "Billing on 15 Dec"}
            href="#service-requests"
          />
          <Cells.Cell
            icon="file-text"
            label="Contract"
            value={<Chip status="ok">Valid for</Chip>}
            meta="until 31 Dec 2027"
            href="/contracts/customer"
          />
        </Cells>
        <Pane.Split>
          <Pane label="Overview">
            <Section title="Upcoming" count={props.empty ? undefined : 2} actions={[{ label: "Add to-do", icon: "plus" }]}>
              {props.empty ? (
                <Empty illustration={<Illustration name="done" />} text="Nothing to do for this customer." />
              ) : (
                <>
                  <Row
                    yours
                    strong
                    icon="signature"
                    lines={["Signature pending", "AP-2611-00021 · since 18 Nov"]}
                    action={{ label: "Open approval" }}
                  />
                  <Row strong icon="packages" lines={["3 devices need an update", "by 12 Dec"]} action={{ label: "Plan update" }} />
                </>
              )}
            </Section>
            {/* The history loads on its own: its states stand in this section, the rest of the record stays. */}
            <Section
              title="Activity"
              // The overview cell already links to all deliveries; do not link the same collection twice.
            >
              {props.failed ? (
                <Failed text="The activity could not be loaded. The rest of the record is unaffected." onRetry={() => location.reload()} />
              ) : props.loading ? (
                <Loading rows={2} lines={2} />
              ) : props.empty ? (
                <Empty
                  illustration={<Illustration name="welcome" />}
                  text="No service requests yet."
                  action={{ label: "Add service request", icon: "plus" }}
                />
              ) : (
                <Digest
                  items={[
                    {
                      icon: "package",
                      color: area.deliveries,
                      date: "3 Nov",
                      title: "SR-2611-00009",
                      href: "/deliveries/sr-2611-00009",
                      state: { icon: "settings", label: "Active" },
                      text: (
                        <>
                          8 devices are still missing. The service visit ends <Text weight="strong">tomorrow</Text>.
                        </>
                      ),
                    },
                    {
                      icon: "package",
                      color: area.deliveries,
                      date: "14 Oct",
                      title: "SR-2610-00031",
                      href: "/deliveries/sr-2610-00031",
                      state: { icon: "check", label: "Billed", tone: "ok" },
                      text: "Paid on 15 Nov",
                    },
                  ]}
                />
              )}
            </Section>
          </Pane>
          <Pane side label="Details" width={{ min: 280, default: 360 }}>
            <Canvas label="Map of the address" height={176}>
              <span />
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
                    value: <Text href="mailto:l.sommer@example.de">l.sommer@example.com</Text>,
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
