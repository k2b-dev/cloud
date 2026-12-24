import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./file-previews";

test("both modal and embedded file previews use Lightbox and editors may keep FileView", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-file-previews-rule-"));
  try {
    const files = {
      "package.json": JSON.stringify({ workspaces: { packages: ["apps/cloud/services/demo", "packages/ui"] } }),
      // An attachment preview in an own dialog: the PDF and the video are found.
      "apps/cloud/services/demo/src/AttachmentDialog.tsx": [
        "export const open = () => dialogCore.open((close) => (",
        "  <PanelDialog>",
        '    <PdfViewer data={blob} title="Invoice" />',
        '    <video src="/clip.mp4" controls />',
        '    <audio src="/memo.m4a" controls />',
        "  </PanelDialog>",
        "));",
      ].join("\n"),
      // A read-only viewer belongs in the embedded Lightbox, even next to an editor.
      "apps/cloud/services/demo/src/Preview.tsx": "<><FileView file={file} load={load} /><FileView load={() => read()} save={save} /></>",
      "apps/cloud/services/demo/src/old.ts": 'export { Lightbox as default } from "@k2b/ui";',
      "apps/cloud/services/demo/src/alias.tsx": 'import { Lightbox as Gallery } from "@k2b/ui";',
      "apps/cloud/services/demo/src/current.ts": 'export { Lightbox as default } from "@k2b/ui/v2";',
      "apps/cloud/services/demo/src/Editor.tsx": "<Lightbox embedded items={files} renderers={null} />",
      "apps/cloud/services/demo/src/Report.tsx": '<section><PdfViewer data={blob} title="Report" /></section>',
      "apps/cloud/services/demo/src/Gallery.tsx": [
        "const confirm = () => prompts.dialog((close) => <p>Delete?</p>);",
        "<Lightbox items={items} index={index()} onIndexChange={setIndex} onClose={close} />",
      ].join("\n"),
      "apps/cloud/services/demo/src/Preview.test.tsx": "dialogCore.open(() => <PdfViewer data={blob} title='x' />)",
      // The library owns its viewers.
      "packages/ui/src/content/Viewer.tsx": "<Dialog><FileView file={file} load={load} /></Dialog>",
    };
    for (const [path, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), content);
    }
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    expect(findings.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`).sort()).toEqual([
      "apps/cloud/services/demo/src/AttachmentDialog.tsx:3",
      "apps/cloud/services/demo/src/AttachmentDialog.tsx:4",
      "apps/cloud/services/demo/src/AttachmentDialog.tsx:5",
      "apps/cloud/services/demo/src/Preview.tsx:1",
      "apps/cloud/services/demo/src/Report.tsx:1",
      "apps/cloud/services/demo/src/alias.tsx:1",
      "apps/cloud/services/demo/src/old.ts:1",
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
