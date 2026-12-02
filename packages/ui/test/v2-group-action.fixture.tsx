import { Chip, List, ListGroup, Pane, Row, Section, Table, Workspace } from "../src/v2";

export const GroupActionFixture = (props: { actions?: boolean; grid?: boolean }) => (
  <Workspace>
    <Pane label="Groups">
      <Section title="People">
        <List label="People">
          <ListGroup label="Team" count={2} action={props.actions === false ? undefined : { label: "Show people", href: "#people" }} />
          <Row lines={["Alex Turner"]} />
          <Row lines={["Sam Carter"]} />
        </List>
      </Section>
      <Section title="Workshops">
        <Table
          label="Workshops"
          columns={[
            { title: "Workshop", width: { fixed: 220 }, cell: (name) => name },
            { title: "State", cell: () => "Ready for review" },
          ]}
          rows={["North workshop", "South workshop"]}
          rowKey={(name) => name}
          sticky={props.grid}
          group={() => ({
            key: "open",
            head: () => <Chip status="warn">Open</Chip>,
            meta: "2",
            count: "2",
            action: props.actions === false ? undefined : { label: "Show workshops", href: "#workshops" },
          })}
          phone={(name) => ({ lines: [name, "Ready for review"] })}
        />
      </Section>
    </Pane>
  </Workspace>
);
