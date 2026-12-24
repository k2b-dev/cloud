import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { checkQuietStateSource, PAGES, rule } from "./quiet-states";

const tsx = "apps/cloud/services/example/src/Workspace.tsx";
const named = (source: string, file = tsx) => checkQuietStateSource(file, source).map(({ message }) => message.split(" ")[0]);

test("finds a title on an empty and a failed place", () => {
  expect(named("<Empty title={t.none} text={t.next} />")).toEqual(["Empty"]);
  expect(named('<Empty title="No notes yet" titleLevel={3} text={t.next}></Empty>')).toEqual(["Empty"]);
  expect(named("<Failed title={t.failed} text={t.again} onRetry={retry} />")).toEqual(["Failed"]);
  expect(named('<Placeholder variant="panel" title={t.none} description={t.next} />')).toEqual(["Placeholder"]);
  expect(named('<Placeholder state="error" title={t.failed} />')).toEqual(["Placeholder"]);
  expect(named("<Show when={rows().length} fallback={<Empty title={t.none} text={t.next} />}><List /></Show>")).toEqual(["Empty"]);
});

test("finds a title in the empty state of a table, also in a condition", () => {
  expect(named("<Table empty={{ title: t.none, text: t.next }} />")).toEqual(["empty"]);
  expect(named("<Table empty={search() ? { title: t.noHits, text: t.other } : { text: t.none }} />")).toEqual(["empty"]);
  expect(named("<Table empty={ready() && { title: t.none, text: t.next }} />")).toEqual(["empty"]);
});

test("leaves one sentence, a loading place and the title of anything else alone", () => {
  expect(named("<Empty text={t.none} inlineAction={{ label: t.add, onClick: add }} />")).toEqual([]);
  expect(named("<Failed text={t.failed} onRetry={retry} />")).toEqual([]);
  expect(named("<Table empty={{ text: t.none }} />")).toEqual([]);
  expect(named('<Placeholder state="loading" title={t.wait} />')).toEqual([]);
  expect(named("<Notice title={t.conflict}>{t.text}</Notice>")).toEqual([]);
  expect(named("<ErrorScreen title={t.notFound} text={t.next} />")).toEqual([]);
});

test("reads apps only, not the libraries, tests, harnesses and whole pages", () => {
  const place = "<Empty title={t.none} text={t.next} />";
  expect(named(place, "apps/cloud/pwas/example/src/App.tsx")).toEqual(["Empty"]);
  expect(named(place, "packages/ui/src/v2/part.tsx")).toEqual([]);
  expect(named(place, "apps/cloud/services/example/src/Workspace.render.test.tsx")).toEqual([]);
  expect(named(place, "apps/cloud/services/example/src/Workspace.browser-harness.tsx")).toEqual([]);
  for (const page of PAGES) expect(named(place, page)).toEqual([]);
});

test("every excepted page exists and still has a title", async () => {
  for (const page of PAGES) {
    const source = await Bun.file(resolve(import.meta.dir, "../..", page)).text();
    expect({ page, titled: checkQuietStateSource(tsx, source).length > 0 }).toEqual({ page, titled: true });
  }
});

test("a new title fails with its place", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-quiet-states-"));
  try {
    await mkdir(dirname(join(root, tsx)), { recursive: true });
    await writeFile(join(root, tsx), "<>\n  <Empty title={t.none} text={t.next} />\n</>");
    expect(await rule.run({ workspaceRoot: root, fix: false, flags: new Set() })).toMatchObject([{ file: join(root, tsx), line: 2 }]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
