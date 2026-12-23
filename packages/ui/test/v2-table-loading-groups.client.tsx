import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { Bar, Button, Chip, Pane, Table, Workspace } from "../src/v2";

const rows = [
  { id: "one", day: "Wednesday, 2 December", name: "Visitor guide", detail: "Updated by Alex" },
  { id: "two", day: "Wednesday, 2 December", name: "Workshop notes", detail: "Updated by Sam" },
  { id: "three", day: "Tuesday, 1 December", name: "Shift schedule", detail: "Updated by Robin" },
];

const Fixture = () => {
  const plain = new URLSearchParams(location.search).has("plain");
  const many = new URLSearchParams(location.search).has("many");
  const [items, setItems] = createSignal(
    many ? Array.from({ length: 120 }, (_, i) => ({ ...rows[i % rows.length]!, id: String(i) })) : rows,
  );
  const [loading, setLoading] = createSignal(false);
  return (
    <Workspace>
      <Pane
        label="Activity"
        head={
          <Bar
            end={
              <>
                <Button onClick={() => setLoading((value) => !value)}>Toggle loading</Button>
                <Button onClick={() => setItems(rows.map((row) => ({ ...row, name: `${row.name} revised` })))}>Replace rows</Button>
                <Button onClick={() => setItems([])}>Clear rows</Button>
              </>
            }
          />
        }
      >
        <Table
          label="Activity"
          rows={items()}
          rowKey={(row) => row.id}
          virtual={new URLSearchParams(location.search).has("virtual") ? { restoreKey: "loading-groups" } : undefined}
          sticky={!new URLSearchParams(location.search).has("nosticky")}
          loading={loading() && (many && items().length ? { rows: items().length } : true)}
          group={
            plain
              ? undefined
              : (row) => ({ key: row.day, head: () => row.day, meta: "2 files", action: { label: "Open day", onClick: () => undefined } })
          }
          columns={[
            { title: "File", cell: (row) => row.name },
            { title: "Change", cell: (row) => row.detail },
          ]}
          phone={(row) => ({
            lines: [row.name, row.detail],
            time: plain ? "18:20:00" : undefined,
            marks: plain ? <Chip status="ok">Info</Chip> : undefined,
          })}
        />
      </Pane>
    </Workspace>
  );
};

const root = document.getElementById("root");
if (!root) throw new Error("table loading groups: #root is missing");
render(() => <Fixture />, root);
window.__k2Mounted = true;
