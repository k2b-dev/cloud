import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./glass-surfaces";

test("allows blur only on the overlay surface, dialog backdrops, and the privacy veil", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-glass-surfaces-rule-"));
  try {
    const files = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/demo"] } }),
      "apps/cloud/services/demo/src/app.css": [
        ".k2b-ui .k2b-overlay-surface { backdrop-filter: blur(22px) saturate(1.6); }",
        ".k2b-ui .k2b-dialog::backdrop { backdrop-filter: blur(8px); }",
        ".cloud-privacy-veil { backdrop-filter: blur(24px); }",
        ".cloud-privacy-veil .card, .cloud-privacy-veil-note { backdrop-filter: blur(4px); }",
        ".save-bar { backdrop-filter: none; }",
        "/* .comment { backdrop-filter: blur(2px); } */",
        ".save-bar { background: white; backdrop-filter: blur(12px); }",
        ".k2-ui .k2-overlay-surface { backdrop-filter: blur(22px) saturate(1.6); }",
        ".k2-ui .k2-lightbox-tools { backdrop-filter: blur(22px); }",
        ".k2-ui .k2-overlay-surface-note { backdrop-filter: blur(22px); }",
        "@utility menu-surface { -webkit-backdrop-filter: blur(14px); }",
        "@media (min-width: 40rem) { .chip { @apply backdrop-blur-sm; } }",
      ].join("\n"),
      "apps/cloud/services/demo/src/page.tsx": [
        '<div class="k2b-overlay-surface backdrop-blur-none" />',
        '<div class="bg-white/90 backdrop-blur-sm" />',
        '<div class="dark:backdrop-blur" />',
        "<div style={{ backdropFilter: 'blur(4px)' }} />",
      ].join("\n"),
      "apps/cloud/services/demo/src/page.test.tsx": '<div class="backdrop-blur" />',
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`).sort()).toEqual([
      "apps/cloud/services/demo/src/app.css:10",
      "apps/cloud/services/demo/src/app.css:11",
      "apps/cloud/services/demo/src/app.css:12",
      "apps/cloud/services/demo/src/app.css:4",
      "apps/cloud/services/demo/src/app.css:7",
      "apps/cloud/services/demo/src/app.css:9",
      "apps/cloud/services/demo/src/page.tsx:2",
      "apps/cloud/services/demo/src/page.tsx:3",
      "apps/cloud/services/demo/src/page.tsx:4",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
