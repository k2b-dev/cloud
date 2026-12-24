import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./menu-groups";

test("counts literal spreads and submenus once, skips choices, short lists and named groups", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-menu-groups-"));
  const seven = Array(7).fill('{label:"Action", onClick: run}').join(",");
  try {
    const files = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/demo"] } }),
      "apps/cloud/services/demo/src/menu.tsx": [
        `const menu: MenuEntry[] = [${seven}, ...[{label:"More", items:[]}]];`,
        `<Dropdown.Root items={[${seven}, {items:[{label:"Delete",action:run}]}]} />;`,
        `<Menu items={[${seven}, {title:"Links",items:[{label:"Copy"}]}]} />;`,
        `<Menu items={[${seven}, {title:"Order",choice:key,items:[${seven}]}]} />;`,
        `<Menu items={[${seven}]} />;`,
        `<Menu items={[{label:"More",items:[${seven},{label:"Copy"}]}]} />;`,
        `// menu-groups: allow list of destinations`,
        `const otherMenu = [${seven}, {label:"Home"}];`,
      ].join("\n"),
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`)).toEqual([
      "apps/cloud/services/demo/src/menu.tsx:1",
      "apps/cloud/services/demo/src/menu.tsx:2",
      "apps/cloud/services/demo/src/menu.tsx:6",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
