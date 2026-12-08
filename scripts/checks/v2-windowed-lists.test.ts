import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { rule, windowedListFindings } from "./v2-windowed-lists";

const screen = 'import { Button, List, Row } from "@k2b/ui/v2";\n';
const file = "packages/notes/src/frontend/Screen.tsx";
const lines = (source: string) => windowedListFindings(file, source).map(({ line }) => line);

test("a button that pages a list is a finding at its tag, by its handler or by its words (#5064)", () => {
  const list = "<List><For each={rows()}>{(row) => <Row lines={[row.name]} />}</For></List>";
  expect(lines(`${screen}const a = <>${list}\n<Button onClick={() => void pages.loadMore()}>{t().more}</Button></>;`)).toEqual([3]);
  expect(lines(`${screen}const a = <>${list}\n<button type="button" onClick={props.onLoadMore}>More</button></>;`)).toEqual([3]);
  expect(lines(`${screen}const a = <>${list}\n<Button onClick={next}>{t().loadMore}</Button></>;`)).toEqual([3]);
  expect(lines(`${screen}const a = <>${list}\n<Button onClick={() => fetchNextPage()} label="Older" /></>;`)).toEqual([3]);
  expect(lines(`${screen}const a = <>${list}\n<Button onClick={() => void loadOlder()}>Older</Button></>;`)).toEqual([3]);
  expect(lines(`${screen}const a = <>${list}\n<button onClick={() => showMore(group)}>{t().morePlaces}</button></>;`)).toEqual([3]);
});

test("a windowed list, other buttons and paging words outside a button are no finding", () => {
  // VirtualList and Table virtual load their next page themselves; the query is only handed over
  expect(
    lines(
      `${screen}const a = <VirtualList items={items()} rowKey={(row) => row.id} restoreKey="k" paging={pages}>{(row) => <Row lines={[row.name]} />}</VirtualList>;`,
    ),
  ).toEqual([]);
  expect(lines(`${screen}const a = <Table rows={rows()} virtual={{ restoreKey: "k" }} paging={pages} columns={columns} />;`)).toEqual([]);
  // a busy signal named like the step is no step, nor is a word that only contains one
  expect(lines(`${screen}const a = <Button disabled={pages.loadingMore()} onClick={save}>{t().loadMoreSettings}</Button>;`)).toEqual([]);
  expect(lines(`${screen}const a = <Button onClick={() => setOpen(true)}>{t().showAll}</Button>;`)).toEqual([]);
  // a string or a comment is no call
  expect(lines(`${screen}const a = <Button label="loadMore" onClick={save}>{/* loadMore */}</Button>;`)).toEqual([]);
  // a nested button counts once
  expect(lines(`${screen}const a = <Button onClick={loadMore}><button onClick={loadMore} /></Button>;`)).toEqual([2]);
});

const fixture = async (sources: Record<string, string>, baseline?: string, others: Record<string, string> = {}) => {
  const root = await mkdtemp(join(tmpdir(), "v2-windowed-lists-"));
  const baselinePath = join(root, "scripts/checks/v2-windowed-lists.baseline/notes");
  await mkdir(dirname(baselinePath), { recursive: true });
  for (const [path, source] of Object.entries(sources)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), source);
  }
  if (baseline !== undefined) await writeFile(baselinePath, baseline);
  for (const [name, list] of Object.entries(others)) await writeFile(join(dirname(baselinePath), name), list);
  return {
    baselinePath,
    run: (fix = false) => rule.run({ workspaceRoot: root, fix, flags: new Set() }),
    dispose: () => rm(root, { recursive: true, force: true }),
  };
};
const paged = `${screen}const a = <Button onClick={() => void pages.loadMore()}>More</Button>;\n`;

test("only v2 screens count: no test, harness, fixture, @k2b/ui or screen without v2", async () => {
  const data = await fixture({
    [file]: paged,
    "packages/notes/src/frontend/v2/Part.tsx": paged,
    "packages/notes/src/frontend/Old.tsx": "const a = <Button onClick={loadMore}>More</Button>;",
    "packages/notes/src/frontend/Screen.test.tsx": paged,
    "packages/notes/src/frontend/v2/Screen.browser-harness.tsx": paged,
    "packages/ui/src/v2/Table.tsx": paged,
  });
  try {
    expect((await data.run()).map(({ file }) => file).sort()).toEqual([file, "packages/notes/src/frontend/v2/Part.tsx"]);
  } finally {
    await data.dispose();
  }
});

test("the baseline never rises, --fix only lowers and keeps a package's own notes", async () => {
  const known = "packages/notes/src/frontend/Known.tsx";
  const gone = "packages/notes/src/frontend/Gone.tsx";
  const note = "# Not a v2 screen yet, so not counted: a reason.";
  const data = await fixture({ [file]: paged, [known]: paged }, `${note}\n${known} | 1\n${gone} | 1\n`);
  try {
    // a new file fails, a lower count asks for --fix
    expect((await data.run()).map(({ file, message }) => `${file} ${message.split(" ").slice(0, 4).join(" ")}`)).toEqual([
      `${file} a button loads more`,
      "scripts/checks/v2-windowed-lists.baseline/notes packages/notes/src/frontend/Gone.tsx has 0 finding(s),",
    ]);
    // --fix removes the gone entry, never adds the new file, and keeps the note
    expect((await data.run(true)).map(({ file }) => file)).toEqual([file]);
    const written = await readFile(data.baselinePath, "utf8");
    expect(written).toContain(`${note}\n${known} | 1\n`);
    expect(written).not.toContain(gone);
    expect(written).not.toContain(`${file} |`);
  } finally {
    await data.dispose();
  }
});

test("--fix removes an emptied package list, keeps one with a note, and refuses another package's entry", async () => {
  const mail = "packages/mail/src/frontend/Gone.tsx";
  const files = "packages/files/src/frontend/Gone.tsx";
  const data = await fixture({}, undefined, {
    mail: `${mail} | 1\n`,
    files: `# Not a v2 screen yet: a reason.\n${files} | 1\n`,
  });
  try {
    await data.run(true);
    expect(existsSync(join(dirname(data.baselinePath), "mail"))).toBe(false);
    expect(await readFile(join(dirname(data.baselinePath), "files"), "utf8")).toEndWith("# Not a v2 screen yet: a reason.\n");
  } finally {
    await data.dispose();
  }
  const wrong = await fixture({}, "packages/mail/src/frontend/Mail.tsx | 1\n");
  try {
    expect((await wrong.run())[0]?.message).toContain("baseline entry in notes");
  } finally {
    await wrong.dispose();
  }
});
