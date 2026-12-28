import { render } from "solid-js/web";
import { type Column, Pane, Section, Table, type TableGroup, Text, Workspace } from "../src/v2";

// A small table in two groups and a large table (a grid) in the same groups (src/v2/table-group-rhythm.browser.test.ts):
// the small table's group heads stand as a list's (air above, one clear line, none under them), also in the phone form
// of a third table, and the large table keeps its tinted band, in its phone form too.

declare global {
  interface Window {
    __k2Mounted?: boolean;
    /** Set before the fixture mounts: the groups are only headings (`groupsFold={false}`). */
    __groupHeadings?: boolean;
    /** Set before the fixture mounts: each group says how many returns it holds and when they arrived. */
    __groupWords?: boolean;
  }
}

type Bucket = { name: string; kind: string; size: string; state: "default" | "further" };
const buckets: Bucket[] = [
  { name: "Dateien", kind: "S3", size: "48 GB", state: "default" },
  { name: "Notizbücher", kind: "S3", size: "3 GB", state: "default" },
  { name: "Archiv 2024", kind: "Filegate", size: "112 GB", state: "further" },
  { name: "Scans", kind: "Filegate", size: "9 GB", state: "further" },
];
const columns: Column<Bucket>[] = [
  { title: "Name", cell: (row: Bucket) => row.name, width: { min: 160, default: 220 } },
  { title: "Art", cell: (row: Bucket) => row.kind, width: { fixed: 120 } },
  { title: "Größe", cell: (row: Bucket) => row.size, align: "end" },
];
const group = (row: Bucket): TableGroup => ({
  key: row.state,
  head: () => <Text weight="strong">{row.state === "default" ? "Standard" : "Weitere"}</Text>,
  ...(window.__groupWords ? { count: "14 returns", meta: "arrived Mon, 14 Sep" } : { meta: "2" }),
});

const fold = window.__groupHeadings ? false : undefined;
const root = document.getElementById("root");
if (!root) throw new Error("table-group-rhythm: #root is missing");
render(
  () => (
    <Workspace>
      <Pane label="Speicher">
        <Section title="Speicher" count="4">
          <Table label="Speicher" rows={buckets} columns={columns} rowKey={(row) => row.name} group={group} groupsFold={fold} />
        </Section>
        <Section title="Telefon" count="4">
          <Table
            label="Speicher Telefon"
            rows={buckets}
            columns={columns}
            rowKey={(row) => row.name}
            group={group}
            groupsFold={fold}
            phone={(row) => ({ lines: [row.name, row.kind] })}
          />
        </Section>
        <Section title="Groß" count="4">
          <Table
            label="Speicher groß"
            rows={buckets}
            columns={columns}
            rowKey={(row) => row.name}
            group={group}
            groupsFold={fold}
            sticky
            phone={(row) => ({ lines: [row.name, row.kind] })}
          />
        </Section>
      </Pane>
    </Workspace>
  ),
  root,
);
window.__k2Mounted = true;
