import { expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkStateMotifSource, formatBaseline, rule } from "./state-motifs";

const tsx = "apps/cloud/services/example/src/Workspace.tsx";
const keys = (source: string, file = tsx) => checkStateMotifSource(file, source).map(({ key }) => key.slice(file.length + 3));

test("finds an app's own empty line and its icon in a circle", () => {
  expect(keys('<p class="ab-empty">{t.none}</p>')).toEqual(["state | ab-empty"]);
  expect(keys('<div class="ab-none"><span class="ab-circle"><i class="ti ti-search" /></span>No hits</div>')).toEqual(["state | ab-none"]);
  expect(keys('<li class="row ab-quiet">Nothing</li>')).toEqual(["state | ab-quiet"]);
  expect(keys('<p class="cloud-search__empty">None</p>')).toEqual(["state | cloud-search__empty"]);
});

test("finds a line of the app's own in the place of a list without entries, once", () => {
  expect(keys("<Show when={rows().length} fallback={<p>{t.none}</p>}><List /></Show>")).toEqual(["line | fallback p"]);
  expect(keys("<Show when={rows().length > 0} fallback={<Text muted>{t.none}</Text>}><List /></Show>")).toEqual(["line | fallback Text"]);
  expect(keys('<Show when={rows().length} fallback={<p class="ab-empty">{t.none}</p>}><List /></Show>')).toEqual(["line | fallback p"]);
});

test("finds an icon or a tone on Empty", () => {
  expect(keys('<Empty icon="inbox" text={t.none} />')).toEqual(["icon | Empty icon"]);
  expect(keys('<Empty icon={failed ? "x" : "y"} tone="bad" text={t.none} />')).toEqual(["icon | Empty icon", "icon | Empty tone"]);
  expect(keys('<Placeholder icon="ti ti-lock" title={t.none} />')).toEqual(["icon | Placeholder icon"]);
  expect(keys('<Placeholder state="loading" icon="ti ti-refresh" title={t.wait} />')).toEqual([]);
  expect(keys('<Table empty={{ icon: "inbox", text: t.none }} />')).toEqual(["icon | empty icon"]);
  expect(keys('<Table empty={search() ? { icon: "x", text: t.no } : { text: t.none }} />')).toEqual(["icon | empty icon"]);
  expect(keys('<Workspace detailEmpty={{ icon: "mail", text: t.choose }} />')).toEqual(["icon | detailEmpty icon"]);
  expect(keys('<Table empty={{ illustration: <Illustration name="search" />, text: t.none }} />')).toEqual([]);
});

test("leaves the shared states, their wrappers and utility classes alone", () => {
  expect(keys("<Empty text={t.none} />")).toEqual([]);
  expect(keys('<Empty illustration={<Illustration name="search" />} text={t.none} />')).toEqual([]);
  expect(keys('<div class="ab-empty"><Empty text={t.none} /></div>')).toEqual([]);
  expect(keys("<Show when={rows().length} fallback={<Empty text={t.none} />}><List /></Show>")).toEqual([]);
  expect(keys("<Show when={rows().length} fallback={<div><Failed text={t.no} onRetry={retry} /></div>}><List /></Show>")).toEqual([]);
  expect(keys('<i class="flex-none sm:pointer-events-none select-none leading-none" />')).toEqual([]);
  expect(keys('<div class="k2b-quiet-scrollbar">{rows}</div>')).toEqual([]);
  expect(keys("<Show when={open()} fallback={<p>{t.closed}</p>}><List /></Show>")).toEqual([]);
  expect(keys("<Show when={tags().length} fallback={<span>{t.none}</span>}><Tags /></Show>")).toEqual([]);
});

test("reads apps only, not the libraries, tests and harnesses", () => {
  const line = '<p class="ab-empty">{t.none}</p>';
  expect(keys(line, "packages/ui/src/v2/part.tsx")).toEqual([]);
  expect(keys(line, "apps/cloud/services/example/src/Workspace.render.test.tsx")).toEqual([]);
  expect(keys(line, "apps/cloud/services/example/src/Workspace.browser-harness.tsx")).toEqual([]);
});

test("the baseline keeps known places, a new one fails, and --fix removes what is resolved", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-state-motifs-"));
  const warn = spyOn(console, "warn").mockImplementation(() => undefined);
  const write = async (path: string, text: string) => {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  };
  const run = (fix = false) => rule.run({ workspaceRoot: root, fix, flags: new Set() });
  const baseline = "scripts/checks/state-motifs.baseline";
  try {
    await write(tsx, '<p class="ab-empty">{t.none}</p>');
    expect(await run()).toHaveLength(1);
    await write(baseline, formatBaseline([`${tsx} | state | ab-empty`]));
    expect(await run()).toEqual([]);
    await write(tsx, '<><p class="ab-empty">{t.none}</p><p class="ab-empty">{t.other}</p></>');
    expect(await run()).toHaveLength(1);
    await write(tsx, "<Empty text={t.none} />");
    expect(await run()).toEqual([]);
    await run(true);
    expect(await readFile(join(root, baseline), "utf8")).toBe(formatBaseline([]));
  } finally {
    warn.mockRestore();
    await rm(root, { recursive: true, force: true });
  }
});
