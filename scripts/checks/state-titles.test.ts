import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkStateTitleSource, formatBaseline, rule } from "./state-titles";

const tsx = "apps/cloud/services/example/src/Workspace.tsx";
const keys = (source: string, file = tsx) => checkStateTitleSource(file, source).map(({ key }) => key.slice(file.length + 3));

test("finds an empty and a failed place that is one sentence", () => {
  expect(keys("<Empty text={t.none} />")).toEqual(["Empty"]);
  expect(keys("<Failed text={t.failed} onRetry={retry} />")).toEqual(["Failed"]);
  expect(keys('<Placeholder description={t.none} illustration={<Illustration name="inbox" />} />')).toEqual(["Placeholder"]);
  expect(keys('<Placeholder state="error" description={t.failed} />')).toEqual(["Placeholder"]);
  expect(keys("<Show when={rows().length} fallback={<Empty text={t.none} />}><List /></Show>")).toEqual(["Empty"]);
});

test("finds the empty state of a table without a title, also in a condition", () => {
  expect(keys("<Table empty={{ text: t.none }} />")).toEqual(["empty"]);
  expect(keys("<Table empty={search() ? { title: t.noHits, text: t.other } : { text: t.none }} />")).toEqual(["empty"]);
  expect(keys("<Table empty={ready() && { text: t.none }} />")).toEqual(["empty"]);
});

test("a title satisfies it, whatever words it takes", () => {
  expect(keys("<Empty title={t.none} text={t.next} />")).toEqual([]);
  expect(keys("<Empty title={search() ? t.noHits : t.none} titleLevel={3} text={t.next} />")).toEqual([]);
  expect(keys("<Failed title={t.failed} text={t.again} onRetry={retry} />")).toEqual([]);
  expect(keys('<Placeholder variant="panel" title={t.none} titleLevel={2} description={t.next} />')).toEqual([]);
  expect(keys("<Table empty={{ title: t.none, text: t.next }} />")).toEqual([]);
});

test("leaves quiet lines, loading and a cleared list alone", () => {
  expect(keys("<Empty quiet text={t.none} />")).toEqual([]);
  expect(keys("<Failed quiet text={t.failed} onRetry={retry} />")).toEqual([]);
  expect(keys("<Table empty={{ quiet: true, text: t.none }} />")).toEqual([]);
  expect(keys('<Placeholder state="loading" description={t.wait} />')).toEqual([]);
  expect(keys('<Placeholder variant="inline" description={t.none} />')).toEqual([]);
  expect(keys('<Placeholder variant={rows.length ? "inline" : "compact"} description={t.failed} />')).toEqual([]);
  expect(keys('<Placeholder align="left" description={t.none} />')).toEqual([]);
  expect(keys("<Empty {...props} />")).toEqual([]);
  expect(keys("<Done label={t.done} />")).toEqual([]);
  expect(keys("<Workspace detailEmpty={{ text: t.nothingSelected }} />")).toEqual([]);
});

test("reads apps only, not the libraries, tests and harnesses", () => {
  const place = "<Empty text={t.none} />";
  expect(keys(place, "apps/cloud/pwas/example/src/App.tsx")).toEqual(["Empty"]);
  expect(keys(place, "packages/ui/src/v2/part.tsx")).toEqual([]);
  expect(keys(place, "apps/cloud/services/example/src/Workspace.render.test.tsx")).toEqual([]);
  expect(keys(place, "apps/cloud/services/example/src/Workspace.browser-harness.tsx")).toEqual([]);
});

test("the baseline keeps known places, a new one fails, and --fix removes what is resolved", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-state-titles-"));
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  const run = (fix = false) => rule.run({ workspaceRoot: root, fix, flags: new Set() });
  const baseline = "scripts/checks/state-titles.baseline";
  try {
    await write(tsx, "<Empty text={t.none} />");
    expect(await run()).toMatchObject([{ file: join(root, tsx), line: 1 }]);
    await write(baseline, formatBaseline([`${tsx} | Empty`]));
    expect(await run()).toEqual([]);
    await write(tsx, "<><Empty text={t.none} /><Empty text={t.other} /></>");
    expect(await run()).toHaveLength(1);
    // a resolved line only warns, so work on two apps at a time does not block each other
    await write(tsx, "<Empty title={t.none} text={t.next} />");
    expect(await run()).toEqual([]);
    expect(await readFile(join(root, baseline), "utf8")).toBe(formatBaseline([`${tsx} | Empty`]));
    await run(true);
    expect(await readFile(join(root, baseline), "utf8")).toBe(formatBaseline([]));
  } finally {
    warn.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
