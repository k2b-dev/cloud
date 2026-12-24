import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./v2-field-type";

test("reports type set on a v2 field's parts outside @k2b/ui, and allows colour, layout and justified exceptions", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-v2-field-type-rule-"));
  try {
    const files = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/demo", "packages/ui"] } }),
      "packages/ui/src/v2/v2.css": ".k2-ui .k2-input > input { font: var(--k2-t-row); }",
      "apps/cloud/services/demo/src/port.css": [
        ".sub .k2-input > input { font-size: 15px; }",
        ".sub .k2-input { width: 240px; color: red; }",
        ".sub .k2-input-value { font-weight: 600; }",
        ".sub .k2-field-label { line-height: 18px; }",
        "@media (max-width: 600px) {",
        "  .sub .k2-input[data-tags] > .k2-chip { font: 400 12px/16px sans-serif; }",
        "}",
        "/* v2-field-type: allow the hero search reads in the lead size of the mockup */",
        ".hero .k2-input > input { font-size: 18px; }",
        "/* .gone .k2-input { font-size: 11px; } */",
        ".own-input input { font-size: 12px; }",
      ].join("\n"),
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`).sort()).toEqual([
      "apps/cloud/services/demo/src/port.css:1",
      "apps/cloud/services/demo/src/port.css:3",
      "apps/cloud/services/demo/src/port.css:4",
      "apps/cloud/services/demo/src/port.css:6",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
