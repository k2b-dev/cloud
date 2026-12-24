import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { rule } from "./lookup-in-form";

const findings = async (source: string, file = "apps/cloud/services/demo/src/Panel.tsx") => {
  const root = await mkdtemp(join(tmpdir(), "cloud-lookup-in-form-"));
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

const page = (...lines: string[]) => ['import { Dialog, Field, Lookup, Popover } from "@k2b/ui/v2";', ...lines].join("\n");

test("reports a Lookup in a field, as the task form had it", async () => {
  expect(
    await findings(
      page(
        "export const ItemForm = (props) => (",
        '  <form id="item">',
        '    <Field label={t.assignees} name="assignees" optional={t.optional}>',
        "      <Lookup label={t.searchPeople} value={ids()} load={loadPeople} onChange={pickPeople} />",
        "    </Field>",
        "  </form>",
        ");",
      ),
    ),
  ).toEqual(["apps/cloud/services/demo/src/Panel.tsx:5"]);
});

test("reports a Lookup in a dialog that sends, as the group dialogs had it", async () => {
  expect(
    await findings(
      page(
        "export const AddEntriesDialog = (props) => (",
        "  <Dialog",
        "    title={props.title}",
        '    foot={<><Button onClick={close}>{t.cancel}</Button><Button variant="primary" onClick={submit}>{t.add}</Button></>}',
        "  >",
        "    <Lookup label={props.lookup} value={chosen()} onChange={setChosen} load={load} />",
        "  </Dialog>",
        ");",
      ),
    ),
  ).toEqual(["apps/cloud/services/demo/src/Panel.tsx:7"]);
});

test("follows a condition, a helper and a component to where they stand in the file", async () => {
  expect(
    await findings(
      page(
        "const People = (props) => <Lookup label={props.label} value={[]} load={load} onChange={props.onChange} />;",
        "export const Form = () => {",
        "  const groups = () => <Lookup label={t.groups} value={[]} load={load} onChange={set} />;",
        "  return (",
        "    <>",
        "      <Field label={t.people}><People label={t.people} onChange={set} /></Field>",
        "      <Field label={t.groups}>{groups()}</Field>",
        "      <Field label={t.owner}><Show when={ready()} fallback={<Lookup label={t.owner} value={[]} load={load} />}>{name()}</Show></Field>",
        "    </>",
        "  );",
        "};",
      ),
    ),
  ).toEqual([
    "apps/cloud/services/demo/src/Panel.tsx:2",
    "apps/cloud/services/demo/src/Panel.tsx:4",
    "apps/cloud/services/demo/src/Panel.tsx:9",
  ]);
});

test("keeps the Lookup in a popover and in a dialog whose choice is the answer", async () => {
  expect(
    await findings(
      page(
        "export const Picker = () => {",
        "  const search = () => <Lookup label={t.record} single value={[]} load={load} onChange={pick} />;",
        "  return (",
        "    <>",
        "      <Field label={t.record}><Popover title={t.record} content={search()}>{name()}</Popover></Field>",
        "      <Popover title={t.people} content={<Lookup label={t.people} value={[]} load={load} onChange={pick} />}>{t.add}</Popover>",
        "      <Dialog title={t.space} foot={<Button onClick={close}>{t.cancel}</Button>}>",
        "        <Lookup single label={t.space} value={[]} load={load} onChange={([id]) => close(id)} />",
        "      </Dialog>",
        "    </>",
        "  );",
        "};",
      ),
    ),
  ).toEqual([]);
});

test("leaves another component with the same name and the fixtures alone", async () => {
  const field = "export const Form = () => <Field><Lookup label={t.people} value={[]} load={load} /></Field>;";
  expect(await findings(`import { Lookup } from "./Lookup";\n${field}`)).toEqual([]);
  expect(await findings(page(field), "apps/cloud/services/demo/test/panel.fixture.tsx")).toEqual([]);
});
