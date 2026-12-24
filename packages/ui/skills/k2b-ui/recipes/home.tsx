// Recipe: group resources by task. Mark exceptions on their rows.
import { isComposingKey } from "@k2b/stdlib/browser";
import { Bar, Chip, Digest, HeadSearch, Nav, Pane, Row, Section, Tabs, Text, Workspace } from "@k2b/ui/v2";
import { createSignal } from "solid-js";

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
  const [search, setSearch] = createSignal("");
  return (
    <Workspace
      sidebar={
        <Nav
          primary={{
            label: "New",
            icon: "plus",
            items: [
              { label: "Table", href: "?new=table" },
              { label: "Form", href: "?new=form" },
            ],
          }}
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
                { label: "Orders", ...kind.table },
                { label: "Take in order", ...kind.form },
              ],
            },
            {
              label: "Parts & stock",
              items: [
                { label: "Spare parts", ...kind.table },
                { label: "Reorder", ...kind.workflow, dot: props.quiet ? undefined : "bad" },
              ],
            },
            {
              label: "Planning",
              items: [
                { label: "Appointments", ...kind.table },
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
            <HeadSearch
              label="Search Workshop"
              value={search()}
              onInput={setSearch}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isComposingKey(event) && search().trim())
                  location.assign("/search?" + new URLSearchParams({ q: search().trim() }));
              }}
            />
          }
        />
      }
      primary={{
        label: "New",
        icon: "plus",
        items: [
          { label: "Table", href: "?new=table" },
          { label: "Form", href: "?new=form" },
        ],
      }}
    >
      <Pane label="Overview">
        <Section title="Intake" actions={[{ label: "New in Intake", icon: "plus" }]}>
          <Row mark={kind.table} lines={["Orders", "Table · 128 entries · Open 41 · Kanban · Calendar"]} href="#orders" />
          <Row
            mark={kind.form}
            lines={["Take in order", "Form in Orders · public"]}
            marks={props.quiet ? undefined : <Chip yours>7 new</Chip>}
            href="#form"
          />
          <Row
            mark={kind.workflow}
            lines={["Confirmation of receipt", "Workflow · on new order · email to customer"]}
            marks={
              <Chip status="neutral" quiet>
                running · 09:41
              </Chip>
            }
            href="#confirmation"
          />
        </Section>
        <Section title="Parts & stock">
          <Row
            mark={kind.table}
            lines={["Spare parts", "Table · 642 entries"]}
            marks={<Chip status="warn">8 low</Chip>}
            href="#spare-parts"
          />
          <Row mark={kind.table} lines={["Suppliers", "Table · 37 entries · Active 21"]} href="#suppliers" />
          <Row
            mark={kind.workflow}
            lines={["Reorder", "Workflow · daily 06:00"]}
            marks={
              props.quiet ? (
                <Chip status="neutral" quiet>
                  running
                </Chip>
              ) : (
                <Chip status="bad">Supplier unreachable</Chip>
              )
            }
            href="#reorder"
          />
        </Section>
        <Section title="Recently changed">
          <Digest
            timeline
            label="Recently changed"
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
                href: "/orders/latest",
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
