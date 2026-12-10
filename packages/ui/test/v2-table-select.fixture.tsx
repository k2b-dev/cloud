import { createSignal } from "solid-js";
import { Bar, Button, Chip, Pane, Section, Table, Workspace } from "../src/v2";

declare global {
  interface Window {
    __tablePicked?: readonly string[];
    __tableOpened?: number;
    __tableAction?: number;
    __tableRefresh?: () => void;
    __tableLoading?: (loading: boolean) => void;
    __tableByRow?: (enabled: boolean) => void;
  }
}
const rows = [
  { id: "aurora", name: "Aurora workshop", note: "Project brief", locked: false },
  { id: "harbor", name: "Harbor studio", note: "Archive copy", locked: true },
  { id: "maple", name: "Maple books", note: "Print estimate", locked: false },
];

export type TableSelectFixtureProps = { virtual?: boolean; loading?: boolean; titles?: boolean; paired?: boolean; group?: boolean };
export const TableSelectFixture = (props: TableSelectFixtureProps = {}) => {
  const initial = props.virtual ? Array.from({ length: 100 }, (_, i) => ({ ...rows[i % rows.length]!, id: `project-${i}` })) : rows;
  const [items, setItems] = createSignal(initial);
  const [loading, setLoading] = createSignal(props.loading ?? false);
  const [picked, setPicked] = createSignal<readonly string[]>([]);
  const [byRow, setByRow] = createSignal(true);
  const open = () => {
    if (typeof window !== "undefined") window.__tableOpened = (window.__tableOpened ?? 0) + 1;
  };
  if (typeof window !== "undefined") {
    window.__tablePicked = [];
    window.__tableOpened = 0;
    window.__tableAction = 0;
    window.__tableByRow = setByRow;
    window.__tableRefresh = () => setItems((rows) => rows.map((row) => ({ ...row, name: `${row.name} revised` })));
    window.__tableLoading = setLoading;
  }
  return (
    <Workspace>
      <Pane label="Project review" head={<Bar start="Project review" />}>
        <Section title="Documents">
          <Table
            label="Project documents"
            rows={items()}
            virtual={props.virtual ? {} : undefined}
            loading={loading() ? { rows: 3 } : false}
            group={
              props.group
                ? (row) => ({ key: row.locked ? "archive" : "active", head: () => (row.locked ? "Archive" : "Active") })
                : undefined
            }
            rowKey={(row) => row.id}
            select={{
              selected: picked(),
              onChange: (keys) => {
                setPicked(keys);
                window.__tablePicked = keys;
              },
              all: "All documents",
              row: (row) => row.name,
              byRow: byRow(),
              unavailable: (row) => (row.locked ? "Archived documents cannot be selected." : undefined),
            }}
            open={() => ({ href: "#document", onOpen: open })}
            columns={[
              { title: "Project", cell: (row) => (props.paired ? { lines: [row.name, row.note] } : row.name) },
              { title: "Document", cell: (row) => row.note },
              {
                title: "Review",
                cell: () => (
                  <Button
                    variant="text"
                    onClick={() => {
                      window.__tableAction = (window.__tableAction ?? 0) + 1;
                    }}
                  >
                    Preview
                  </Button>
                ),
              },
            ]}
            phone={(row) => ({
              lines: [
                props.titles ? (
                  row.id === "maple" ? (
                    <Button
                      variant="text"
                      onClick={() => {
                        window.__tableAction = (window.__tableAction ?? 0) + 1;
                      }}
                    >
                      {row.name}
                    </Button>
                  ) : (
                    <a href="#independent">{row.name}</a>
                  )
                ) : (
                  row.name
                ),
                row.note,
              ],
              states: (
                <Chip status={row.locked ? "neutral" : "ok"} quiet>
                  {row.locked
                    ? "Archived"
                    : row.id === "maple"
                      ? "Ready for review by the project coordinator before printing"
                      : "Ready for review"}
                </Chip>
              ),
            })}
          />
        </Section>
      </Pane>
    </Workspace>
  );
};
