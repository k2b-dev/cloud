import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./icon-controls";

const findings = async (source: string, file = "apps/cloud/services/demo/src/Panel.tsx") => {
  const root = await mkdtemp(join(tmpdir(), "cloud-icon-controls-"));
  try {
    const path = join(root, file);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, source);
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return found.map((finding) => `${relative(root, finding.file ?? "")}:${finding.line}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("reports icon-only shared buttons and unnamed native controls", async () => {
  expect(
    await findings(
      [
        "export const Panel = () => (",
        "  <div>",
        '    <Button aria-label="Delete"><i class="ti ti-trash" /></Button>',
        '    <ButtonLink href="/x"><i class="ti ti-external-link" /></ButtonLink>',
        '    <button type="button"><i class="ti ti-x" /></button>',
        '    <a href="/admin"><i class="ti ti-check"></i></a>',
        '    <Tooltip.Trigger content="Close"><i class="ti ti-x" /></Tooltip.Trigger>',
        "  </div>",
        ");",
      ].join("\n"),
    ),
  ).toEqual([3, 4, 5, 6, 7].map((line) => `apps/cloud/services/demo/src/Panel.tsx:${line}`));
});

test("accepts icon buttons, named native controls, and controls with visible text", async () => {
  expect(
    await findings(
      [
        "export const Panel = (props: { attrs: object }) => (",
        "  <div>",
        '    <IconButton label="Delete"><i class="ti ti-trash" /></IconButton>',
        '    <Button aria-labelledby="section-title"><i class="ti ti-chevron-up" /></Button>',
        '    <button type="button" aria-label="Close"><i class="ti ti-x" /></button>',
        '    <button type="button" {...props.attrs}><i class="ti ti-x" /></button>',
        '    <Button><i class="ti ti-plus" /> Add</Button>',
        '    <Button><i class="ti ti-plus" /><span class="sr-only">Add</span></Button>',
        "  </div>",
        ");",
      ].join("\n"),
    ),
  ).toEqual([]);
});

const titled = [
  "export const Panel = (props: { name: string }) => (",
  "  <div>",
  '    <button type="button" aria-label="Copy" title="Copy"><i class="ti ti-copy" /></button>',
  '    <a href="/x" title="Open"><Icon name="arrow" /><VisuallyHidden>Open</VisuallyHidden></a>',
  '    <a href="/x" title="Open"><i class="ti ti-arrow" /><span class="sr-only">Open</span></a>',
  '    <button type="button" aria-label={props.name} title={props.name}>{props.name}</button>',
  '    <i class="ti ti-lock" role="img" aria-label="Locked" title="Locked" />',
  '    <fold.Trigger aria-label="Facts" title={props.name}><Icon name="chevron-down" /></fold.Trigger>',
  '    <Button icon="refresh" label="Refresh" title="Refresh" />',
  "  </div>",
  ");",
];

test("in v2, reports the browser's title on a symbol and on an icon button", async () => {
  expect(await findings(['import { Button, tipText } from "@k2b/ui/v2";', ...titled].join("\n"))).toEqual(
    [4, 5, 6, 7, 8, 9, 10].map((line) => `apps/cloud/services/demo/src/Panel.tsx:${line}`),
  );
  // the parts themselves need no import to count, and their `Button` is the part of the same folder
  expect(await findings(titled.join("\n"), "packages/ui/src/v2/panel.tsx")).toEqual(
    [3, 4, 5, 6, 7, 8].map((line) => `packages/ui/src/v2/panel.tsx:${line}`),
  );
  // a v1 screen has no shared tip in reach
  expect(await findings(['import { Button } from "@k2b/ui";', ...titled].join("\n"))).toEqual([]);
});

test("in v2, accepts the shared tip, cut words, headings and a button with words", async () => {
  expect(
    await findings(
      [
        'import { Button, tipText } from "@k2b/ui/v2";',
        "export const Panel = (props: { name: string }) => (",
        "  <div>",
        '    <button type="button" aria-label="Copy" data-k2-tip={tipText()}><i class="ti ti-copy" /></button>',
        '    <a href="/x" title={props.name}><i class="ti ti-file" />{props.name}</a>',
        "    <span title={props.name}>{props.name}</span>",
        '    <iframe title="Preview" src="/x" />',
        '    <Section title="Facts"><Icon name="lock" /></Section>',
        '    <Button title="Restores a copy">Restore</Button>',
        '    <Button icon="refresh" label="Refresh invoice 12" tip="Refresh" />',
        "  </div>",
        ");",
      ].join("\n"),
    ),
  ).toEqual([]);
});
