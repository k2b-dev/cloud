import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./refused-dates";

const src = "apps/cloud/services/demo/src";
/** The places the rule reports in a repository with these files, as `Panel.tsx:3`. */
const findings = async (files: Record<string, string[]>) => {
  const root = await mkdtemp(join(tmpdir(), "cloud-refused-dates-"));
  try {
    for (const [file, lines] of Object.entries(files)) {
      const path = join(root, file.includes("/src/") || file.includes("/test/") ? file : join(src, file));
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, lines.join("\n"));
    }
    const found = await rule.run({ workspaceRoot: root, fix: false, flags: new Set() });
    return found.map((finding) => `${relative(join(root, src), finding.file ?? "")}:${finding.line}`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};
const v2 = 'import { Button, createTypedFields, DateInput, DateTimeInput, Dialog, Field, TimeInput } from "@k2b/ui/v2";';

test("reports a typed date that a button saves, as the key dialog had it", async () => {
  expect(
    await findings({
      "KeyDialog.tsx": [
        v2,
        "export const KeyDialog = () => (",
        '  <Dialog foot={<Button variant="primary" onClick={() => void create()}>Create</Button>}>',
        '    <Field label="Expires">',
        "      <DateInput value={expires()} onInput={setExpires} />",
        "    </Field>",
        "  </Dialog>",
        ");",
      ],
    }),
  ).toEqual(["KeyDialog.tsx:5"]);
});

test("reports every typed field of both generations, and none that only a calendar fills", async () => {
  expect(
    await findings({
      "Second.tsx": [
        'import { DatePicker, DateInput as Day, DateTimeInput, TimeInput } from "@k2b/ui/v2";',
        "export const Second = () => <><Day /><DateTimeInput />",
        "<TimeInput />",
        "<DatePicker /></>;",
      ],
      "First.tsx": [
        'import { DatePicker, DateRangePicker, DateTimePicker, TimeInput } from "@k2b/ui";',
        "export const First = () => <><DatePicker />",
        "<DateRangePicker />",
        "<TimeInput />",
        '<DateTimePicker /><DateRangePicker withTime /><DatePicker appearance="plain" /></>;',
      ],
    }),
  ).toEqual(["First.tsx:2", "First.tsx:3", "First.tsx:4", "Second.tsx:2", "Second.tsx:2", "Second.tsx:3"]);
});

test("accepts createTypedFields only when the save uses its answer", async () => {
  const panel = (save: string) => [
    v2,
    "export const Panel = () => {",
    "  const typed = createTypedFields();",
    `  const save = () => { ${save} };`,
    '  return <><typed.Fields><Field label="Due"><DateInput /></Field></typed.Fields><Button onClick={save} /></>;',
    "};",
  ];
  expect(await findings({ "Panel.tsx": panel("if (!typed.check()) return; send();") })).toEqual([]);
  expect(await findings({ "Panel.tsx": panel("send();") })).toEqual(["Panel.tsx:5"]);
  expect(await findings({ "Panel.tsx": panel("typed.check(); send();") })).toEqual(["Panel.tsx:5"]);
  // another area's answer says nothing about this one
  expect(await findings({ "Panel.tsx": panel("if (other.check()) send();") })).toEqual(["Panel.tsx:5"]);
});

test("accepts a field that says itself whether its text is right, and one that applies at once", async () => {
  expect(
    await findings({
      "Panel.tsx": [
        v2,
        "export const Panel = () => <>",
        "  <DateInput onValidityChange={setRight} />",
        "  {/* refused-dates: allow the day opens at once and nothing is saved */}",
        "  <DateInput onInput={open} />",
        "  {/* refused-dates: allow */}",
        "  <TimeInput onInput={open} />",
        "</>;",
      ],
    }),
  ).toEqual(["Panel.tsx:7"]);
});

test("reports a field in a form that a script sends, unless the save asks the fields", async () => {
  const panel = (fields: string) => [
    v2,
    "export const Panel = () => {",
    "  const typed = createTypedFields();",
    "  let form;",
    "  const save = () => { if (typed.check() && form.reportValidity()) send(); };",
    "  return <form ref={(own) => { form = own; own.onkeydown = () => own.requestSubmit(); }} onSubmit={save}>",
    `    ${fields}`,
    "  </form>;",
    "};",
  ];
  expect(await findings({ "Panel.tsx": panel("<DateInput />") })).toEqual(["Panel.tsx:7"]);
  expect(await findings({ "Panel.tsx": panel("<typed.Fields><DateInput /></typed.Fields>") })).toEqual([]);
});

test("never reports a field in a native form, also from a helper, a component or another file", async () => {
  expect(
    await findings({
      "Form.tsx": [
        v2,
        'import { Ends } from "./parts/Ends";',
        'import Starts from "@/parts/Starts";',
        "const Alarm = () => <TimeInput />;",
        "export const Form = () => {",
        "  const due = () => <DateInput />;",
        "  return (",
        "    <Dialog>",
        "      <form onSubmit={save}>",
        "        <DateTimeInput />{due()}<Alarm /><Starts /><Show when={ends()}><Ends /></Show>",
        "      </form>",
        "    </Dialog>",
        "  );",
        "};",
      ],
      "parts/Ends.tsx": [v2, 'export function Ends() { return <Field label="Ends"><DateInput /></Field>; }'],
      "parts/Starts.tsx": [v2, "export default function Starts() { return <DateInput />; }"],
      // the form is around the content of a component of another file
      "Frame.tsx": ["export const Frame = (props) => <form onSubmit={props.save}>{props.children}</form>;"],
      "Framed.tsx": [v2, 'import { Frame } from "./Frame";', "export const Framed = () => <Frame><DateInput /></Frame>;"],
      // it does not stop by itself, but its handler asks the browser
      "Asking.tsx": [
        v2,
        "export const Asking = () => {",
        "  const save = (event) => { if (event.currentTarget.reportValidity()) send(); };",
        "  return <form noValidate onSubmit={save}><DateInput /></form>;",
        "};",
      ],
    }),
  ).toEqual([]);
});

test("reports a form that does not validate, and a component that one of its pages saves unasked", async () => {
  expect(
    await findings({
      "Silent.tsx": [v2, "export const Silent = () => <form noValidate onSubmit={save}>", "<DateInput /></form>;"],
      "Due.tsx": [v2, "export const Due = () => <DateInput />;"],
      "Form.tsx": ['import { Due } from "./Due";', "export const Form = () => <form><Due /></form>;"],
      "Panel.tsx": ['import { Due } from "./Due";', "export const Panel = () => <Due />;"],
    }),
  ).toEqual(["Due.tsx:2", "Silent.tsx:3"]);
});

test("follows the content of a shared dialog to its typed fields", async () => {
  const dialog = (body: string) => [
    v2,
    "export function SaveDialog(props) {",
    "  const typed = createTypedFields();",
    `  return <Dialog foot={<Button onClick={() => { if (typed.check()) props.save(); }} />}>${body}</Dialog>;`,
    "}",
  ];
  const page = [v2, 'import { SaveDialog } from "./SaveDialog";', "export const Hours = () => <SaveDialog><TimeInput /></SaveDialog>;"];
  expect(await findings({ "SaveDialog.tsx": dialog("<typed.Fields>{props.children}</typed.Fields>"), "Hours.tsx": page })).toEqual([]);
  expect(await findings({ "SaveDialog.tsx": dialog("{props.children}"), "Hours.tsx": page })).toEqual(["Hours.tsx:3"]);
});

test("leaves out tests, fixtures and the library itself", async () => {
  const bare = [v2, "export const Bare = () => <DateInput />;"];
  expect(
    await findings({
      "Panel.test.tsx": bare,
      "apps/cloud/services/demo/test/fixture.tsx": bare,
      "packages/ui/src/v2/demo.tsx": bare,
    }),
  ).toEqual([]);
});
