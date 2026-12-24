import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { layoutInV2Source, rule, v2InStylesheet } from "./v2-app-layout-css";

const lines = (hits: { line: number; message: string }[]) => hits.map((hit) => [hit.line, hit.message.split(";")[0]]);
const screen = (...source: string[]) => lines(layoutInV2Source("Screen.tsx", source.join("\n")));

test("red: layout CSS in a v2 screen, also in a slot prop and as a spread", () => {
  expect(
    screen(
      'import { Pane, Row, Band, Canvas } from "@k2b/ui/v2";',
      'import "./mail.css";',
      "export const Inbox = () => (",
      '  <Pane head={<div class="flex gap-2">Inbox</div>}>',
      '    <div style={{ padding: "8px" }}>',
      '      <Row title="A" {...{ class: "pl-5" }} />',
      "    </div>",
      "    <style>{'.x { margin: 0 }'}</style>",
      '    <Band><Canvas class="h-40" /></Band>',
      "  </Pane>",
      ");",
    ),
  ).toEqual([
    [2, "imports the stylesheet ./mail.css into a v2 screen"],
    [4, "class on <div> in a v2 screen"],
    [5, "style on <div> in a v2 screen"],
    [6, "class spread onto <Row> in a v2 screen"],
    [8, "<style> in a v2 screen"],
    [9, "class on <Canvas> in a v2 screen"],
  ]);
});

test("red: attr: and prop: forms, spreads onto plain elements, styling refs and innerHTML", () => {
  expect(
    screen(
      'import { Pane, Row } from "@k2b/ui/v2";',
      "export const Inbox = (props: { extra: object; html: string }) => (",
      "  <Pane>",
      '    <p attr:style="margin: 0">a</p>',
      '    <p attr:class="mt-2">b</p>',
      '    <p prop:className="mt-2">c</p>',
      "    <p {...props.extra}>d</p>",
      "    <p ref={(el) => { el.style.marginTop = '4px'; }}>e</p>",
      "    <p ref={(el) => el.classList.add('pl-5')}>f</p>",
      "    <div innerHTML={props.html} />",
      "  </Pane>",
      ");",
    ),
  ).toEqual([
    [4, "attr:style on <p> in a v2 screen"],
    [5, "attr:class on <p> in a v2 screen"],
    [6, "prop:className on <p> in a v2 screen"],
    [7, "a spread onto <p> in a v2 screen can carry class or style"],
    [8, "the ref of <p> styles the element in a v2 screen"],
    [9, "the ref of <p> styles the element in a v2 screen"],
    [10, "innerHTML on <div> in a v2 screen brings its own markup and styles"],
  ]);
});

test("green: a spread onto a primitive, a ref that does not style, everything inside Canvas", () => {
  expect(
    screen(
      'import { Band, Canvas, Row } from "@k2b/ui/v2";',
      "export const Radar = (props: { row: object }) => {",
      "  let focus: HTMLElement | undefined;",
      "  return (",
      "    <Band>",
      "      <Row {...props.row} />",
      "      <Canvas label=\"Radar\"><svg class=\"radar\" ref={(el) => { el.style.opacity = '1'; }}><circle style={{ fill: 'red' }} /></svg></Canvas>",
      "      <p ref={focus}>text</p>",
      "    </Band>",
      "  );",
      "};",
    ),
  ).toEqual([]);
});

test("red: a Canvas around the whole screen or inside a plain element; green: in a primitive, a slot or Solid's control flow", () => {
  expect(
    screen(
      'import { Show } from "solid-js";',
      'import { Band, Canvas, Pane } from "@k2b/ui/v2";',
      'export const Whole = () => <Canvas label="Screen"><div class="free">everything</div></Canvas>;',
      'export const Inside = () => <Pane><section><Canvas label="Map" /></section></Pane>;',
      "export const Fine = (props: { on: boolean }) => (",
      '  <Pane head={<Canvas label="Spark" />}>',
      '    <Band><Show when={props.on}><><Canvas label="Radar" /></></Show></Band>',
      "  </Pane>",
      ");",
    ),
  ).toEqual([
    [3, "<Canvas> stands as the root of a component"],
    [4, "<Canvas> stands outside a v2 primitive"],
  ]);
});

test("green: a Canvas in a slot of Cloud's AdminWorkspace stands in a Workspace; red: one in another component's slot", () => {
  expect(
    screen(
      'import { AdminWorkspace } from "@k2b/cloud/ssr/islands";',
      'import { Canvas, Pane } from "@k2b/ui/v2";',
      'import { Other } from "./other";',
      "export const Admin = (props: { nav: never }) => (",
      '  <AdminWorkspace nav={props.nav} top={<Canvas label="Band"><div class="free" /></Canvas>}>',
      '    <Pane label="Liste" />',
      "  </AdminWorkspace>",
      ");",
      'export const Elsewhere = () => <Pane><Other top={<Canvas label="Band" />} /></Pane>;',
    ),
  ).toEqual([[9, "<Canvas> stands outside a v2 primitive"]]);
});

test("green: a v1 screen is untouched, also with a type-only import from v2", () => {
  expect(
    screen('import { Button } from "@k2b/ui";', 'export const Old = () => <div class="flex gap-2 p-4"><Button>Save</Button></div>;'),
  ).toEqual([]);
  expect(
    screen(
      'import type { TypeRole } from "@k2b/ui/v2";',
      'import { type typeRoles } from "@k2b/ui/v2";',
      'export const Old = (props: { role: TypeRole }) => <div class="flex gap-2">{props.role}</div>;',
    ),
  ).toEqual([]);
});

test("green: a visitor task's own markup in the Empfang column; red: the same beside it or in a frame without reception", () => {
  const page = (frame: string) =>
    screen(
      'import { MinimalLayout as Frame } from "@k2b/cloud/ssr";',
      'import { Button } from "@k2b/ui/v2";',
      "export const SignIn = () => (",
      `  <Frame c={c} ui="v2" ${frame}>`,
      '    <section class="core-visit"><h1 class="cv-title">Anmelden</h1><Button>Weiter</Button></section>',
      "  </Frame>",
      ");",
      'export const Beside = () => <div class="cv-gap"><Button>Weiter</Button></div>;',
    );
  expect(page('reception={{ width: "form" }}')).toEqual([[8, "class on <div> in a v2 screen"]]);
  expect(page('measure="task"')).toEqual([
    [5, "class on <section> in a v2 screen"],
    [5, "class on <h1> in a v2 screen"],
    [8, "class on <div> in a v2 screen"],
  ]);
  // the frame alone makes no v2 screen: a v1 visitor page keeps its classes
  expect(
    screen(
      'import { MinimalLayout } from "@k2b/cloud/ssr";',
      'export const Old = () => <MinimalLayout c={c}><div class="p-4">Hallo</div></MinimalLayout>;',
    ),
  ).toEqual([]);
});

test("red: a dynamic import makes a v2 screen, and its Canvas counts", () => {
  expect(
    screen(
      "export const Lazy = async () => {",
      '  const { Band, Canvas: Drawing } = await import("@k2b/ui/v2");',
      '  return <Band><Drawing label="x"><svg class="free" /></Drawing><p class="mt-2">x</p></Band>;',
      "};",
    ),
  ).toEqual([[3, "class on <p> in a v2 screen"]]);
});

test("red: an app stylesheet that restyles v2; green: its own classes and the canvas scope", () => {
  const css = [
    ".mail-list { display: grid; }",
    "/* .k2-row in a comment is fine */",
    ".k2-ui .k2-row { padding: 0; }",
    '[data-k2-role="pane"] > div { gap: 4px; }',
    '[data-k2-canvas="radar"] circle { fill: red; }',
    ".mail { --k2-edge: 24px; }",
  ].join("\n");
  expect(lines(v2InStylesheet(css))).toEqual([
    [3, ".k2-ui .k2-row restyles the v2 class .k2-row"],
    [4, '[data-k2-role="pane"] > div restyles the v2 attribute data-k2-role'],
    [6, "sets the v2 token --k2-edge"],
  ]);
});

const tree = async (files: Record<string, string>) => {
  const root = await mkdtemp(join(tmpdir(), "v2-app-layout-css-"));
  try {
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ workspaces: { packages: ["apps/cloud/services/mail", "apps/cloud/services/spaces", "packages/ui"] } }),
    );
    for (const [name, source] of Object.entries(files)) {
      await mkdir(dirname(join(root, name)), { recursive: true });
      await writeFile(join(root, name), source);
    }
    const findings = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    // Directory order differs between file systems.
    return findings.map((finding) => [finding.file, finding.line, finding.message.split(";")[0]]).sort();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

test("the rule scans applications only, not libraries", async () => {
  const screenSource = 'import { Pane } from "@k2b/ui/v2";\nexport const A = () => <Pane><p class="mt-2">x</p></Pane>;\n';
  expect(
    await tree({
      "apps/cloud/services/mail/src/A.tsx": screenSource,
      "apps/cloud/services/mail/src/A.test.tsx": screenSource,
      "packages/ui/src/v2/Pane.tsx": screenSource,
      "apps/cloud/services/mail/src/app.css": ".k2-row { height: 44px; }\n",
    }),
  ).toEqual([
    ["apps/cloud/services/mail/src/A.tsx", 2, "class on <p> in a v2 screen"],
    ["apps/cloud/services/mail/src/app.css", 1, ".k2-row restyles the v2 class .k2-row"],
  ]);
});

test("red: a local barrel that re-exports v2 makes a v2 screen; green: a module that only uses v2 inside", async () => {
  expect(
    await tree({
      "apps/cloud/services/mail/src/ui.ts": 'export { Band, Canvas as Drawing } from "@k2b/ui/v2";\n',
      "apps/cloud/services/mail/src/all.ts": 'export * from "@k2b/ui/v2";\n',
      "apps/cloud/services/mail/src/Row.tsx": 'import { Row } from "@k2b/ui/v2";\nexport const MailRow = () => <Row title="x" />;\n',
      "apps/cloud/services/mail/src/A.tsx": [
        'import { Band, Drawing } from "./ui";',
        'export const A = () => <Band><Drawing label="x"><svg class="free" /></Drawing><p class="mt-2">x</p></Band>;',
      ].join("\n"),
      "apps/cloud/services/mail/src/B.tsx":
        'import * as ui from "./all";\nexport const B = () => <ui.Band><ui.Canvas label="y"><i class="free" /></ui.Canvas><b class="m-1" /></ui.Band>;\n',
      "apps/cloud/services/mail/src/C.tsx":
        'import { MailRow } from "./Row";\nexport const C = () => <div class="flex"><MailRow /></div>;\n',
    }),
  ).toEqual([
    ["apps/cloud/services/mail/src/A.tsx", 2, "class on <p> in a v2 screen"],
    ["apps/cloud/services/mail/src/B.tsx", 2, "class on <b> in a v2 screen"],
  ]);
});

// The MOCKUP-PORT standard: a row component that draws the mockup's markup and uses v2 controls in it, as W3's Spaces
// list row does. It is named `*.port.tsx` (beside its `*.port.css`), its root carries `data-port`, and its screen places
// every use of it inside a Canvas.
const itemRow = [
  'import { Avatar, Button, Menu } from "@k2b/ui/v2";',
  'import { Show } from "solid-js";',
  "export default function ItemRow(props: { title: string; late: boolean; people: { name: string }[] }) {",
  "  return (",
  '    <div class="sl-it" classList={{ "sl-late": props.late }} data-port="">',
  '      <span class="sl-t">{props.title}</span>',
  "      <Show when={props.people.length}>",
  "        <Avatar.Stack people={props.people} />",
  "      </Show>",
  '      <span class="sl-acts">',
  '        <Button icon="player-play">Dran</Button>',
  '        <Menu label="Mehr" items={[]} />',
  "      </span>",
  "    </div>",
  "  );",
  "}",
].join("\n");

test("green: a port component draws its own markup with classes beside v2 controls, and its screen places it in a Canvas", async () => {
  expect(
    await tree({
      "apps/cloud/services/spaces/src/list/ItemRow.port.tsx": itemRow,
      "apps/cloud/services/spaces/src/list/List.tsx": [
        'import { Canvas, Pane } from "@k2b/ui/v2";',
        'import { For } from "solid-js";',
        'import ItemRow from "./ItemRow.port";',
        "export const List = (props: { items: { title: string }[] }) => (",
        '  <Pane label="Liste">',
        '    <Canvas label="Liste">',
        "      <For each={props.items}>{(item) => <ItemRow title={item.title} late={false} people={[]} />}</For>",
        "    </Canvas>",
        "  </Pane>",
        ");",
      ].join("\n"),
    }),
  ).toEqual([]);
});

test("a port can style its SSR anchor, while inline styles and other components stay protected", () => {
  const view = [
    'import { Button } from "@k2b/ui/v2";',
    'import { Link as Anchor } from "@k2b/ssr/nav";',
    'import { Link } from "./custom";',
    'export const Card = () => <div data-port="">',
    '  <Anchor href="/item" class="card-title">Item</Anchor>',
    '  <Anchor href="/other" style={{ color: "red" }}>Other</Anchor>',
    '  <Button class="card-title">Save</Button>',
    '  <Link class="card-title">Back</Link>',
    "</div>;",
  ].join("\n");
  expect(lines(layoutInV2Source("Card.port.tsx", view))).toEqual([
    [6, "style on <Anchor> in a port component"],
    [7, "class on <Button> in a port component restyles a v2 part"],
    [8, "class on <Link> in a port component restyles a v2 part"],
  ]);
  expect(lines(layoutInV2Source("Card.tsx", view))).toContainEqual([5, "class on <Anchor> in a v2 screen"]);
});

test("red: the same row without the .port.tsx name, a port used outside a Canvas, a port root without data-port, style and a class on a v2 part", async () => {
  expect(
    await tree({
      "apps/cloud/services/spaces/src/list/ItemRow.tsx": itemRow,
      "apps/cloud/services/spaces/src/list/ItemRow.port.tsx": itemRow,
      "apps/cloud/services/spaces/src/list/Outside.tsx": [
        'import { Pane } from "@k2b/ui/v2";',
        'import ItemRow from "./ItemRow.port";',
        'export const Outside = () => <Pane label="Liste"><ItemRow title="a" late={false} people={[]} /></Pane>;',
      ].join("\n"),
      "apps/cloud/services/spaces/src/list/Plain.tsx": [
        'import ItemRow from "./ItemRow.port.tsx";',
        'export const Plain = () => <section><ItemRow title="a" late={false} people={[]} /></section>;',
      ].join("\n"),
      "apps/cloud/services/spaces/src/list/Bad.port.tsx": [
        'import { Button } from "@k2b/ui/v2";',
        "export const Bad = () => (",
        '  <div class="sl-bad" style={{ color: "red" }}>',
        '    <Button class="big">Los</Button>',
        "  </div>",
        ");",
      ].join("\n"),
    }),
  ).toEqual([
    ["apps/cloud/services/spaces/src/list/Bad.port.tsx", 3, "<div> is the root of the port component Bad without data-port"],
    ["apps/cloud/services/spaces/src/list/Bad.port.tsx", 3, "style on <div> in a port component"],
    ["apps/cloud/services/spaces/src/list/Bad.port.tsx", 4, "class on <Button> in a port component restyles a v2 part"],
    ["apps/cloud/services/spaces/src/list/ItemRow.tsx", 10, "class on <span> in a v2 screen"],
    ["apps/cloud/services/spaces/src/list/ItemRow.tsx", 5, "class on <div> in a v2 screen"],
    ["apps/cloud/services/spaces/src/list/ItemRow.tsx", 5, "classList on <div> in a v2 screen"],
    ["apps/cloud/services/spaces/src/list/ItemRow.tsx", 6, "class on <span> in a v2 screen"],
    ["apps/cloud/services/spaces/src/list/Outside.tsx", 3, "<ItemRow> comes from the port ItemRow.port.tsx and stands outside a Canvas"],
    ["apps/cloud/services/spaces/src/list/Plain.tsx", 2, "<ItemRow> comes from the port ItemRow.port.tsx and stands outside a Canvas"],
  ]);
});

test("ports nest: Canvas → a port → a port passes, an island in the chain is a port too; a port placed by a plain file outside a Canvas fails", async () => {
  const section = [
    'import { Menu } from "@k2b/ui/v2";',
    "export const PortSection = (props: { title: string }) => (",
    '  <section class="sp-sec" data-port="">',
    '    <h2 class="sp-h">{props.title}</h2>',
    '    <Menu label="Mehr" items={[]} />',
    "  </section>",
    ");",
  ].join("\n");
  expect(
    await tree({
      "apps/cloud/services/spaces/src/settings/section.port.tsx": section,
      "apps/cloud/services/spaces/src/settings/body.port.tsx": [
        'import { PortSection } from "./section.port";',
        'export const PortBody = () => <div class="sp-body" data-port=""><PortSection title="Status" /></div>;',
      ].join("\n"),
      "apps/cloud/services/spaces/src/settings/Settings.port.island.tsx": [
        'import { Button } from "@k2b/ui/v2";',
        'import { PortBody } from "./body.port";',
        "export default function Settings() {",
        '  return <div class="sp-set" data-port=""><PortBody /><Button>Speichern</Button></div>;',
        "}",
      ].join("\n"),
      "apps/cloud/services/spaces/src/settings/page.tsx": [
        'import { Canvas, Pane } from "@k2b/ui/v2";',
        'import Settings from "./Settings.port.island";',
        'export const Page = () => <Pane label="Einstellungen"><Canvas label="Einstellungen"><Settings /></Canvas></Pane>;',
      ].join("\n"),
      "apps/cloud/services/spaces/src/settings/Loose.tsx": [
        'import { Pane } from "@k2b/ui/v2";',
        'import { PortSection } from "./section.port";',
        'export const Loose = () => <Pane label="x"><PortSection title="Status" /></Pane>;',
      ].join("\n"),
    }),
  ).toEqual([
    [
      "apps/cloud/services/spaces/src/settings/Loose.tsx",
      3,
      "<PortSection> comes from the port section.port.tsx and stands outside a Canvas",
    ],
  ]);
});

test("a component of the screen that the screen places only in a Canvas draws its ports there; also used outside, or a port inside an exported component's primitive, it does not", async () => {
  const section = [
    "export const PortSection = (props: { title: string }) => (",
    '  <section class="vs-sec" data-port="">{props.title}</section>',
    ");",
  ].join("\n");
  expect(
    await tree({
      "apps/cloud/services/spaces/src/settings/section.port.tsx": section,
      "apps/cloud/services/spaces/src/settings/Settings.tsx": [
        'import { Canvas, Pane } from "@k2b/ui/v2";',
        'import { PortSection } from "./section.port";',
        "function ScheduleArea() {",
        '  return <><PortSection title="Öffnungszeiten" /><Hours /></>;',
        "}",
        'const Hours = () => <PortSection title="Schichten" />;',
        'export const Settings = () => <Pane label="x"><Canvas label="Plan"><ScheduleArea /></Canvas></Pane>;',
      ].join("\n"),
      "apps/cloud/services/spaces/src/settings/Loose.tsx": [
        'import { Canvas, Pane } from "@k2b/ui/v2";',
        'import { PortSection } from "./section.port";',
        'const Twice = () => <PortSection title="Zweimal" />;',
        'export const Shared = () => <Pane label="y"><PortSection title="Exportiert" /></Pane>;',
        'export const Loose = () => <Pane label="x"><Canvas label="Plan"><Twice /><Shared /></Canvas><Twice /></Pane>;',
      ].join("\n"),
    }),
  ).toEqual([
    [
      "apps/cloud/services/spaces/src/settings/Loose.tsx",
      3,
      "<PortSection> comes from the port section.port.tsx and stands outside a Canvas",
    ],
    [
      "apps/cloud/services/spaces/src/settings/Loose.tsx",
      4,
      "<PortSection> comes from the port section.port.tsx and stands outside a Canvas",
    ],
  ]);
});

test("a port at the root of an exported component is placed where that component is used, as Venue's guest page in its frame", async () => {
  const body = [
    "export const GuestBody = (props: { name: string }) => (",
    '  <div class="vg-body" data-port="">{props.name}</div>',
    ");",
  ].join("\n");
  expect(
    await tree({
      "apps/cloud/services/spaces/src/guest/guest-page.port.tsx": body,
      "apps/cloud/services/spaces/src/guest/guest-page.tsx": [
        'import { Button } from "@k2b/ui/v2";',
        'import { Show } from "solid-js";',
        'import { GuestBody } from "./guest-page.port";',
        "export const GuestPage = (props: { name?: string }) => (",
        '  <Show when={props.name} fallback={<Button href="/app">Zurück</Button>}>{(name) => <GuestBody name={name()} />}</Show>',
        ");",
        "function Wrapped() {",
        '  return <GuestBody name="x" />;',
        "}",
        "export { Wrapped };",
        'export default () => <GuestBody name="y" />;',
      ].join("\n"),
    }),
  ).toEqual([]);
});

test("what a placed port holds, as children or in a slot, stands in its drawing; under a port placed nowhere it does not", async () => {
  const ports = [
    'export const SectionPort = (props: { children?: unknown; more?: unknown }) => <section class="m-sec" data-port="">{props.children}{props.more}</section>;',
    'export const RowPort = (props: { name: string }) => <div class="m-row" data-port="">{props.name}</div>;',
  ].join("\n");
  expect(
    await tree({
      "apps/cloud/services/spaces/src/history/history.port.tsx": ports,
      "apps/cloud/services/spaces/src/history/History.tsx": [
        'import { Notice } from "@k2b/ui/v2";',
        'import { RowPort, SectionPort } from "./history.port";',
        "export default function History() {",
        '  return <SectionPort more={<RowPort name="Mehr" />}><RowPort name="Eins" /></SectionPort>;',
        "}",
        'export const Loose = () => <Notice tone="bad"><SectionPort><RowPort name="Zwei" /></SectionPort></Notice>;',
      ].join("\n"),
    }),
  ).toEqual([
    ["apps/cloud/services/spaces/src/history/History.tsx", 6, "<RowPort> comes from the port history.port.tsx and stands outside a Canvas"],
    [
      "apps/cloud/services/spaces/src/history/History.tsx",
      6,
      "<SectionPort> comes from the port history.port.tsx and stands outside a Canvas",
    ],
  ]);
});
