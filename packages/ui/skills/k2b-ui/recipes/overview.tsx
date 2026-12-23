// Recipe: an overview of things that each have a face (the bases of Grids, the projects of a team). Each thing leads
// with its mark in the sidebar, on its card and in its rows; people stand beside what they did.
import {
  Bar,
  Chip,
  Digest,
  Empty,
  Illustration,
  Input,
  List,
  Nav,
  Pane,
  Row,
  Section,
  StatusRow,
  Tabs,
  Text,
  Tiles,
  Workspace,
} from "@k2b/ui/v2";

// The data colour and symbol of each base, the same in the sidebar and on the card.
const base = {
  workshop: { icon: "tool", color: "#c2410c" },
  customers: { icon: "users", color: "#2563eb" },
  stock: { icon: "building-warehouse", color: "#0f766e" },
  staff: { icon: "id-badge-2", color: "#7c3aed" },
  money: { icon: "coin-euro", color: "#15803d" },
  events: { icon: "confetti", color: "#db2777" },
};
// Each kind of thing in a base has one colour, so a table looks like a table everywhere.
const kind = {
  table: { icon: "table", color: "#008f4c" },
  board: { icon: "layout-kanban", color: "#0e7490" },
  form: { icon: "forms", color: "#c2410c" },
};
const people = {
  felix: { name: "Felix Thal" },
  jonas: { name: "Jonas Kern" },
  mira: { name: "Mira Solberg" },
  ada: { name: "Ada Renz" },
  jana: { name: "Jana Berger" },
  sami: { name: "Sami Yilmaz" },
  lena: { name: "Lena Hartwig" },
  tom: { name: "Tom Oswald" },
};

// `empty`: a new installation without a base yet.
type Props = { empty?: boolean };

export default function BasesOverview(props: Props) {
  return (
    <Workspace
      sidebar={
        <Nav
          primary={{ label: "New base", icon: "plus" }}
          title="Grids"
          icon="table"
          groups={[
            {
              items: [
                { label: "Overview", icon: "layout-grid", current: true },
                { label: "Apps", icon: "apps", count: 4 },
              ],
            },
            {
              label: "Bases",
              items: props.empty
                ? []
                : [
                    { label: "Workshop", ...base.workshop },
                    { label: "Customers & orders", ...base.customers },
                    { label: "North warehouse", ...base.stock, dot: "warn" },
                    { label: "Staff", ...base.staff },
                    { label: "Finance 2027", ...base.money },
                    { label: "Events", ...base.events },
                  ],
            },
          ]}
          foot={[
            { label: "Templates", icon: "template" },
            { label: "Bin", icon: "trash" },
          ]}
        />
      }
      head={
        <Bar
          start={
            <Tabs
              label="Views"
              items={[
                { label: "Overview", current: true },
                { label: "All bases", count: props.empty ? undefined : 6, href: "#all" },
                { label: "Apps", count: 4, href: "#apps" },
              ]}
            />
          }
          end={
            <>
              <Input type="search" icon="search" label="Bases and tables" placeholder="Bases and tables" />
            </>
          }
        />
      }
      primary={{ label: "New base", icon: "plus" }}
    >
      <Pane
        label="Overview"
        status={
          props.empty ? undefined : (
            <StatusRow
              // A status chip can wrap below the statement on the phone, leaving the full link readable.
              lead="3 requests need you"
              href="#requests"
              marks={<Chip status="bad">Reordering workshop supplies failed</Chip>}
            />
          )
        }
      >
        <Pane.Split>
          <Pane label="Bases">
            <Section
              title="Last used"
              count={props.empty ? undefined : "5 of 6"}
              // All bases already has its one link in the head's tabs.
            >
              <Tiles
                variant="card"
                label="Bases"
                // a card with its own href owns its one destination, so its stats stay plain
                items={
                  props.empty
                    ? []
                    : [
                        {
                          ...base.workshop,
                          title: "Workshop",
                          meta: "Orders, spare parts and appointments",
                          href: "#workshop",
                          stats: [
                            { icon: "table", label: "6 tables" },
                            { icon: "forms", label: "2 forms" },
                          ],
                          people: [people.felix, people.jonas, people.mira, people.tom, people.sami],
                          foot: "Felix · 2 min ago",
                          trend: {
                            values: [12, 22, 16, 28, 20, 34, 41],
                            label: "Workshop: up from 12 to 41 changes in 7 days",
                          },
                        },
                        {
                          ...base.customers,
                          title: "Customers & orders",
                          meta: "CRM with quotes and invoices",
                          href: "#customers",
                          stats: [
                            { icon: "table", label: "9 tables" },
                            { icon: "file-text", label: "4 templates" },
                          ],
                          people: [people.ada, people.jana, people.mira, people.felix],
                          foot: "Ada · 14 min ago",
                          trend: { values: [30, 41, 33, 45, 38, 9, 36], label: "Customers & orders: 9 to 45 changes a day, 36 today" },
                        },
                        {
                          ...base.stock,
                          title: "North warehouse",
                          meta: "Devices, installations, stocktake",
                          href: "#warehouse",
                          stats: [
                            { icon: "table", label: "7 tables" },
                            { icon: "alert-circle", label: "8 low", status: "warn" },
                          ],
                          people: [people.sami, people.felix],
                          foot: "Sami · 1 h ago",
                          trend: { values: [14, 12, 18, 16, 10, 4, 20], label: "North warehouse: 20 changes today, the most this week" },
                        },
                        {
                          ...base.staff,
                          title: "Staff",
                          meta: "Leave, shifts and training",
                          href: "#staff",
                          stats: [
                            { icon: "table", label: "5 tables" },
                            { label: "3 requests", yours: true },
                          ],
                          people: [people.lena, people.mira],
                          foot: "Lena · yesterday",
                          trend: { values: [8, 10, 6, 12, 8, 2, 14], label: "Staff: 14 changes today, the most this week" },
                        },
                        {
                          ...base.money,
                          title: "Finance 2027",
                          meta: "Budget, accounts, receipts",
                          href: "#finance",
                          stats: [
                            { icon: "table", label: "6 tables" },
                            { icon: "lock", label: "3 people" },
                          ],
                          people: [people.ada, people.mira, people.tom],
                          foot: "Ada · Mon",
                          trend: { values: [4, 6, 4, 16, 5, 2, 9], label: "Finance 2027: 2 to 16 changes a day, 9 today" },
                        },
                      ]
                }
                create={{
                  title: "New base",
                  meta: "Start blank or from a template",
                  href: "#new",
                  choices: [{ label: "CRM" }, { label: "Warehouse" }, { label: "Staff" }, { label: "Blank" }],
                }}
              />
            </Section>
            <Section title="Recently opened" count={props.empty ? undefined : 4}>
              {props.empty ? (
                <Empty illustration={<Illustration name="welcome" />} text="Nothing opened yet. A new base comes with its first tables." />
              ) : (
                <List label="Recently opened">
                  <Row
                    mark={kind.table}
                    lines={["Orders", "Workshop · 128 entries"]}
                    time="2 min ago"
                    marks={<Chip status="ok">+12 today</Chip>}
                    href="#orders"
                  />
                  <Row
                    mark={kind.board}
                    lines={["Quotes · Pipeline", "Customers & orders · 54 entries"]}
                    time="14 min ago"
                    href="#pipeline"
                  />
                  <Row
                    mark={kind.table}
                    lines={["Spare parts", "Workshop · 642 entries"]}
                    time="1 h ago"
                    marks={<Chip status="warn">8 low</Chip>}
                    href="#spare-parts"
                  />
                  <Row mark={kind.form} lines={["Leave request", "Staff · 31 entries"]} time="yesterday" href="#holiday" />
                </List>
              )}
            </Section>
          </Pane>
          <Pane side label="Activity" width={{ min: 280, default: 340 }}>
            <Section title="Activity" count="today" more={{ label: "All activity", href: "/activity", forward: true }}>
              {props.empty ? (
                <Empty illustration={<Illustration name="welcome" />} text="See who changed what." />
              ) : (
                <Digest
                  label="Activity"
                  timeline
                  activity={[
                    {
                      id: "orders",
                      person: people.felix,
                      actor: people.felix.name,
                      text: (
                        <>
                          3 entries in <Text weight="strong">Orders</Text> changed
                        </>
                      ),
                      place: "Workshop",
                      time: "09:42",
                      detail: () => (
                        <>
                          Changed by <Text href="/people/felix">Felix Thal</Text>
                        </>
                      ),
                    },
                    {
                      id: "intake",
                      icon: "code",
                      actor: null,
                      text: (
                        <>
                          <Text weight="strong">Lindqvist kitchen, survey</Text> created
                        </>
                      ),
                      place: "Workshop",
                      time: "09:38",
                      detail: () => (
                        <>
                          Through the form <Text href="/forms/intake">Take in order</Text>
                        </>
                      ),
                    },
                    {
                      id: "offers",
                      person: people.ada,
                      actor: people.ada.name,
                      text: (
                        <>
                          2 quotes in <Text weight="strong">Pipeline</Text> won
                        </>
                      ),
                      place: "Customers & orders",
                      time: "09:28",
                      detail: () => (
                        <>
                          Edited by <Text href="/people/ada">Ada Renz</Text>
                        </>
                      ),
                    },
                    {
                      id: "reorder",
                      icon: "code",
                      actor: null,
                      text: (
                        <>
                          <Text weight="strong">Reorder</Text> failed
                        </>
                      ),
                      place: "North warehouse",
                      time: "06:00",
                      detail: () => (
                        <>
                          Supplier unreachable. <Text href="/workflows/reorder">Open reorder</Text>
                        </>
                      ),
                    },
                    {
                      id: "leave",
                      person: people.lena,
                      actor: people.lena.name,
                      text: (
                        <>
                          3 <Text weight="strong">Leave requests</Text> approved
                        </>
                      ),
                      place: "Staff",
                      time: "yesterday, 16:40",
                      detail: () => (
                        <>
                          Approved by <Text href="/people/lena">Lena Hartwig</Text>
                        </>
                      ),
                    },
                  ]}
                />
              )}
            </Section>
          </Pane>
        </Pane.Split>
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  empty: () => <BasesOverview empty />,
};
