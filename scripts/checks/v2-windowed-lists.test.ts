import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { rule, windowedListFindings } from "./v2-windowed-lists";

const screen = 'import { Button, List, Row } from "@k2b/ui/v2";\n';
const file = "apps/cloud/services/notes/src/frontend/Screen.tsx";
const lines = (source: string) => windowedListFindings(file, source).map(({ line }) => line);

test("a button that pages a list is a finding at its tag, by its handler or by its words (#5064)", () => {
  const list = "<List><For each={rows()}>{(row) => <Row lines={[row.name]} />}</For></List>";
  expect(lines(`${screen}const a = <>${list}\n<Button onClick={() => void pages.loadMore()}>{t().more}</Button></>;`)).toEqual([3]);
  expect(lines(`${screen}const a = <>${list}\n<button type="button" onClick={props.onLoadMore}>More</button></>;`)).toEqual([3]);
  expect(lines(`${screen}const a = <>${list}\n<Button onClick={next}>{t().loadMore}</Button></>;`)).toEqual([3]);
  expect(lines(`${screen}const a = <>${list}\n<Button onClick={() => fetchNextPage()} label="Older" /></>;`)).toEqual([3]);
  expect(lines(`${screen}const a = <>${list}\n<Button onClick={() => void loadOlder()}>Older</Button></>;`)).toEqual([3]);
  // a handler named otherwise is read through the function of the file it names
  expect(
    lines(
      `${screen}const showOlder = () => void history.loadMore();\nconst a = <>${list}\n<button onClick={showOlder}>{t().older}</button></>;`,
    ),
  ).toEqual([4]);
  expect(
    lines(
      `${screen}function more(next: boolean) {\n  return next ? pages.loadMore() : pages.refresh();\n}\nconst a = <Button onClick={() => void more(true)}>More</Button>;`,
    ),
  ).toEqual([5]);
});

test("a more prop that pages is a finding at its attribute, also around a button, once (#5064)", () => {
  expect(
    lines(`${screen}const a = <Section\n  title="Comments"\n  more={{ label: t().older, onClick: () => void comments.loadMore() }}\n/>;`),
  ).toEqual([4]);
  expect(
    lines(
      `${screen}const a = <Table rows={rows()} columns={columns}\n  more={<Button onClick={() => void records.loadMore()}>More</Button>} />;`,
    ),
  ).toEqual([3]);
  // a more prop that opens all of it elsewhere is no step
  expect(lines(`${screen}const a = <Section title="Runs" more={{ label: t().all, href: "/runs" }} />;`)).toEqual([]);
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
  // an expander of rows already loaded is no step, whatever its words say
  expect(
    lines(
      `${screen}const showMore = (group: string) => setReach(group, reach() + 20);\nconst a = <button onClick={() => showMore(group)}>{t().showMore}</button>;`,
    ),
  ).toEqual([]);
  expect(lines(`${screen}const a = <button onClick={() => setAll(true)}>{t().showMore({ count: 3 })}</button>;`)).toEqual([]);
  // a link to the next page loads a new page and keeps no rows
  expect(lines(`${screen}const a = <Button href={nextHref()} onClick={loadMore}>{t().loadMore}</Button>;`)).toEqual([]);
  // a nested button counts once
  expect(lines(`${screen}const a = <Button onClick={loadMore}><button onClick={loadMore} /></Button>;`)).toEqual([2]);
});

test("a handler is read through the function its name resolves to: the nearest declaration, in expression position", () => {
  const pager = "const next = () => pages.loadMore();\n";
  // a method, a property name and a JSX attribute name are no use of the file's `next`
  expect(lines(`${screen}${pager}const a = <Button onClick={() => wizard.next()}>Next</Button>;`)).toEqual([]);
  expect(lines(`${screen}${pager}const a = <Button onClick={() => go({ next: 1 })}>Next</Button>;`)).toEqual([]);
  expect(lines(`${screen}${pager}const a = <Button next onClick={save}>Next</Button>;`)).toEqual([]);
  // a parameter and an inner local hide the outer function of that name
  expect(lines(`${screen}${pager}const Part = (next: () => void) => <Button onClick={() => next()}>Next</Button>;`)).toEqual([]);
  expect(
    lines(
      `${screen}const next = () => save();\nconst Part = () => {\n  const next = () => pages.loadMore();\n  return <Button onClick={next}>Next</Button>;\n};`,
    ),
  ).toEqual([5]);
  expect(lines(`${screen}${pager}const a = <Button onClick={next}>Next</Button>;`)).toEqual([3]);
});

test("each function is read once per question: a self-recursive helper ends, and a chain of helpers stays linear", () => {
  expect(lines(`${screen}function more(): void {\n  more();\n}\nconst a = <Button onClick={() => more()}>More</Button>;`)).toEqual([]);
  expect(
    lines(
      `${screen}function more(again: boolean): void {\n  if (again) more(false);\n  else pages.loadMore();\n}\nconst a = <Button onClick={() => more(true)}>More</Button>;`,
    ),
  ).toEqual([6]);
  // each step calls the one before it twice: a copied `seen` per path reads 2^40 calls
  const chain = Array.from(
    { length: 40 },
    (_, step) => `const step${step} = () => ${step ? `step${step - 1}() + step${step - 1}()` : "save()"};`,
  );
  const started = performance.now();
  expect(lines(`${screen}${chain.join("\n")}\nconst a = <Button onClick={step39}>Go</Button>;`)).toEqual([]);
  expect(performance.now() - started).toBeLessThan(1000);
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
    "apps/cloud/services/notes/src/frontend/v2/Part.tsx": paged,
    "apps/cloud/services/notes/src/frontend/Old.tsx": "const a = <Button onClick={loadMore}>More</Button>;",
    "apps/cloud/services/notes/src/frontend/Screen.test.tsx": paged,
    "apps/cloud/services/notes/src/frontend/v2/Screen.browser-harness.tsx": paged,
    "packages/ui/src/v2/Table.tsx": paged,
  });
  try {
    expect((await data.run()).map(({ file }) => file).sort()).toEqual([file, "apps/cloud/services/notes/src/frontend/v2/Part.tsx"]);
  } finally {
    await data.dispose();
  }
});

test("the baseline never rises, --fix only lowers and keeps a package's own notes", async () => {
  const known = "apps/cloud/services/notes/src/frontend/Known.tsx";
  const gone = "apps/cloud/services/notes/src/frontend/Gone.tsx";
  const note = "# note: not a v2 screen yet, so not counted: a reason.";
  const data = await fixture({ [file]: paged, [known]: paged }, `${note}\n${known} | 1\n${gone} | 1\n`);
  try {
    // a new file fails, a lower count asks for --fix
    expect((await data.run()).map(({ file, message }) => `${file} ${message.split(" ").slice(0, 4).join(" ")}`)).toEqual([
      `${file} more rows are added`,
      "scripts/checks/v2-windowed-lists.baseline/notes apps/cloud/services/notes/src/frontend/Gone.tsx has 0 finding(s),",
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

test("a file in the baseline that gains a finding fails with all of its findings, also with --fix", async () => {
  const data = await fixture({ [file]: paged + paged.slice(screen.length) }, `${file} | 1\n`);
  try {
    expect((await data.run()).map(({ file, line }) => `${file}:${line}`)).toEqual([`${file}:2`, `${file}:3`]);
    expect(await data.run(true)).toHaveLength(2);
    expect(await readFile(data.baselinePath, "utf8")).toBe(`${file} | 1\n`);
  } finally {
    await data.dispose();
  }
});

test("--fix removes an emptied package list, keeps one with a note, and refuses another package's entry", async () => {
  const mail = "apps/cloud/services/mail/src/frontend/Gone.tsx";
  const files = "apps/cloud/services/files/src/frontend/Gone.tsx";
  const data = await fixture({}, undefined, {
    mail: `${mail} | 1\n`,
    files: `# an old header line\n# note: not a v2 screen yet: a reason.\n${files} | 1\n`,
  });
  try {
    await data.run(true);
    expect(existsSync(join(dirname(data.baselinePath), "mail"))).toBe(false);
    const kept = await readFile(join(dirname(data.baselinePath), "files"), "utf8");
    // an old header line is header, not a note: the list is written with the current header and its notes only
    expect(kept).toEndWith("# note: not a v2 screen yet: a reason.\n");
    expect(kept).not.toContain("# an old header line");
  } finally {
    await data.dispose();
  }
  const wrong = await fixture({}, "apps/cloud/services/mail/src/frontend/Mail.tsx | 1\n");
  try {
    expect((await wrong.run())[0]?.message).toContain("baseline entry in notes");
  } finally {
    await wrong.dispose();
  }
});
