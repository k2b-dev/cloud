import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./v2-table-names";

test("reports strong text around the name of a table's row, and allows it in other columns, places and files", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-v2-table-names-rule-"));
  try {
    const files = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/demo"] } }),
      "apps/cloud/services/demo/src/orders.tsx": [
        'import { Table, Text } from "@k2b/ui/v2";',
        "export const Orders = () => (",
        "  <Table",
        "    columns={[",
        '      { title: "Order", cell: (row) => ({',
        '        lines: [<Text weight="strong">{row.name}</Text>, row.customer] }) },',
        '      { title: "Total", cell: (row) => <Text weight="strong">{row.total}</Text> },',
        "    ]}",
        "    phone={(row) => ({",
        "      lines: [<strong>{row.name}</strong>, row.customer] })}",
        "  />",
        ");",
        'export const plain = [{ title: "Order", cell: (row) => <Text weight="medium">{row.name}</Text> }];',
        'export const Note = () => <Text weight="strong">Paid</Text>;',
      ].join("\n"),
      "apps/cloud/services/demo/src/other.tsx": 'export const columns = [{ title: "Order", cell: (row) => <b>{row.name}</b> }];',
      "apps/cloud/services/demo/src/orders.test.tsx":
        'import "@k2b/ui/v2";\nexport const columns = [{ title: "Order", cell: (row) => <b>{row.name}</b> }];',
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`)).toEqual([
      "apps/cloud/services/demo/src/orders.tsx:6",
      "apps/cloud/services/demo/src/orders.tsx:10",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
