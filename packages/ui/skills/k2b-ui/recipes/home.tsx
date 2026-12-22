// Recipe: the home of one place (a base, a project): its key numbers with a short history, then its things grouped
// as they are arranged, each with its mark, its figures and its state, then who changed what.
import { Bar, Cells, Chip, Digest, Input, Nav, Pane, Row, Section, Tabs, Text, Workspace } from "@k2b/ui/v2";

// Each kind of thing has one colour, so a table looks like a table in the sidebar and in a row.
const kind = {
  table: { icon: "table", color: "#008f4c" },
  form: { icon: "forms", color: "#c2410c" },
  workflow: { icon: "bolt", color: "#7c3aed" },
  app: { icon: "app-window", color: "#be185d" },
  document: { icon: "file-text", color: "#2563eb" },
};

// `quiet`: a day without anything that needs a person.
type Props = { quiet?: boolean };

export default function PlaceHome(props: Props) {
  return (
    <Workspace
      sidebar={
        <Nav
          primary={{ label: "New", icon: "plus" }}
          title="Workshop"
          icon="tool"
          groups={[
            {
              items: [
                { label: "Overview", icon: "layout-grid", current: true },
                { label: "Query", icon: "code" },
              ],
            },
            {
              label: "Intake",
              items: [
                { label: "Orders", ...kind.table, count: 128 },
                { label: "Take in order", ...kind.form, dot: props.quiet ? undefined : "ok" },
              ],
            },
            {
              label: "Parts & stock",
              items: [
                { label: "Spare parts", ...kind.table, count: 642 },
                { label: "Reorder", ...kind.workflow, dot: props.quiet ? undefined : "bad" },
              ],
            },
            {
              label: "Planning",
              items: [
                { label: "Appointments", ...kind.table, count: 86 },
                { label: "Day plan", ...kind.app },
              ],
            },
          ]}
          foot={[
            { label: "Edit", icon: "pencil" },
            { label: "Settings", icon: "settings" },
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
                { label: "All resources", count: 14, href: "#all" },
                { label: "Activity", href: "#activity" },
              ]}
            />
          }
          end={
            <>
              <Input type="search" icon="search" label="Search Workshop" placeholder="Search Workshop" />
            </>
          }
        />
      }
      primary={{ label: "New", icon: "plus" }}
    >
      <Pane label="Overview">
        <Cells>
          <Cells.Cell
            icon="clipboard-list"
            color={kind.table.color}
            label="Open orders"
            value="41"
            meta="+12 today · 7 through the form"
            trend={{ values: [22, 30, 27, 36, 31, 38, 41], label: "Open orders: up from 22 to 41 in 7 days" }}
            href="#open"
          />
          <Cells.Cell
            icon="calendar-due"
            label="Due today"
            value={props.quiet ? "4" : <Chip status="warn">9 · 3 without a technician</Chip>}
            meta="next 10:30 Lindqvist kitchen"
            href="/appointments?day=2026-11-27"
          />
          <Cells.Cell
            icon="bolt"
            color={kind.workflow.color}
            label="Workflows"
            // Its target is the workflow row below: no second link or chevron here.
            value={props.quiet ? <Chip status="ok">3 running</Chip> : <Chip status="bad">1 error</Chip>}
            meta={props.quiet ? "last 09:41" : "Reorder · today 06:00"}
          />
        </Cells>
        <Section title="Intake" count={3} actions={[{ label: "New in Intake", icon: "plus" }]}>
          <Row
            mark={kind.table}
            lines={["Orders", "Table · 128 entries · Open 41 · Kanban · Calendar"]}
            marks={<Chip status="ok">+12 today</Chip>}
            href="#orders"
          />
          <Row
            mark={kind.form}
            lines={["Take in order", "Form in Orders · public"]}
            marks={props.quiet ? undefined : <Chip yours>7 new</Chip>}
            href="#form"
          />
          <Row
            mark={kind.workflow}
            lines={["Confirmation of receipt", "Workflow · on new order · email to customer"]}
            marks={<Chip status="ok">running · 09:41</Chip>}
            href="#confirmation"
          />
        </Section>
        <Section title="Parts & stock" count={3}>
          <Row
            mark={kind.table}
            lines={["Spare parts", "Table · 642 entries · Reorder 8"]}
            marks={<Chip status="warn">8 low</Chip>}
            href="#spare-parts"
          />
          <Row mark={kind.table} lines={["Suppliers", "Table · 37 entries · Active 21"]} href="#suppliers" />
          <Row
            mark={kind.workflow}
            lines={["Reorder", "Workflow · daily 06:00 · supplier unreachable"]}
            marks={props.quiet ? <Chip status="ok">running</Chip> : <Chip status="bad">Error · 06:00</Chip>}
            href="#reorder"
          />
        </Section>
        <Section title="Recently changed">
          <Digest
            label="Recently changed"
            timeline
            activity={[
              {
                id: "order",
                person: { name: "Felix Thal" },
                actor: "Felix Thal",
                text: (
                  <>
                    <Text weight="strong">Lindqvist kitchen</Text> set to “In progress”
                  </>
                ),
                time: "09:42",
                place: "Orders",
                detail: () => (
                  <>
                    Changed by <Text href="/people/felix">Felix Thal</Text>. <Text href="/orders/kitchen">Open order</Text>
                  </>
                ),
              },
              {
                id: "form",
                icon: "code",
                actor: null,
                text: (
                  <>
                    <Text weight="strong">Oswald bathroom, washstand</Text> created
                  </>
                ),
                time: "09:38",
                place: "Take in order",
                href: "#form",
              },
              {
                id: "appointments",
                person: { name: "Jonas Kern" },
                actor: "Jonas Kern",
                text: (
                  <>
                    6 <Text weight="strong">Appointments</Text> moved to Thursday
                  </>
                ),
                time: "08:57",
                detail: () => (
                  <>
                    Changed by <Text href="/people/jonas">Jonas Kern</Text>. <Text href="/appointments">Open appointments</Text>
                  </>
                ),
              },
            ]}
          />
        </Section>
      </Pane>
    </Workspace>
  );
}

// The states that Fibel's Example offers beside the default; the recipe test renders each one as well.
export const states = {
  quiet: () => <PlaceHome quiet />,
};
