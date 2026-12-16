import { Bar, FilterBar, List, Pane, Row, StatusRow, Table, Text, Workspace } from "../src/v2";
import { defineListQuery, field } from "../src/v2/list-query";

const query = defineListQuery({
  key: "workshops",
  fields: { place: field.text({ label: "Place" }) },
  sort: { fixed: { field: "name", direction: "asc", label: "By name" } },
});

export const TableHeadLineFixture = (props: {
  kind: "status" | "block" | "filter" | "separate" | "list" | "inline";
  phone?: boolean;
  sized?: boolean;
}) => {
  const width = props.sized ? { fixed: 320 } : undefined;
  const rows = ["North workshop", "South workshop"];
  const status = () =>
    props.kind === "filter" || props.kind === "separate" ? (
      <FilterBar query={query} state={query.parse("place=Berlin").state} onChange={() => {}} />
    ) : (
      <StatusRow lead="2 workshops" />
    );
  return (
    <Workspace>
      <Pane
        label="Workshops"
        head={props.kind === "block" ? <Bar start={<Text>Workshops</Text>} /> : undefined}
        status={props.kind === "inline" ? undefined : status()}
      >
        {props.kind === "inline" ? status() : undefined}
        {props.kind === "separate" ? <Text>Workshops in Berlin</Text> : undefined}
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
              { title: "Workshop", cell: (name) => name, width },
              { title: "State", cell: () => "Ready for review", width },
            ]}
            rows={rows}
            phone={props.phone ? (name) => ({ lines: [name, "Ready for review"] }) : undefined}
          />
        )}
      </Pane>
    </Workspace>
  );
};
