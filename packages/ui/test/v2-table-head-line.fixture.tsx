import { Bar, List, Pane, Row, StatusRow, Table, Text, Workspace } from "../src/v2";

export const TableHeadLineFixture = (props: { kind: "status" | "block" | "list" | "inline"; phone?: boolean }) => {
  const rows = ["North workshop", "South workshop"];
  const status = () => <StatusRow lead="2 workshops" />;
  return (
    <Workspace>
      <Pane
        label="Workshops"
        head={props.kind === "block" ? <Bar start={<Text>Workshops</Text>} /> : undefined}
        status={props.kind === "inline" ? undefined : status()}
      >
        {props.kind === "inline" ? status() : undefined}
        {props.kind === "list" ? (
          <List label="Workshops">
            {rows.map((name) => (
              <Row lines={[name]} />
            ))}
          </List>
        ) : (
          <Table
            label="Workshops"
            columns={[
              { title: "Workshop", cell: (name) => name },
              { title: "State", cell: () => "Ready for review" },
            ]}
            rows={rows}
            phone={props.phone ? (name) => ({ lines: [name, "Ready for review"] }) : undefined}
          />
        )}
      </Pane>
    </Workspace>
  );
};
