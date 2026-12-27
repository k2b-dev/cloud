// Explicit entry point: nightly runs this file; ordinary unit discovery excludes test fixtures.
// Needs VIRTUAL_LIST_REFERENCE, a checkout of the reference in its own folder, installed and built.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { appendFileSync, existsSync, realpathSync } from "node:fs";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { browserName } from "./browser";
import { launchHookMs } from "./browser-budget";
import { type BuiltList, buildList, ownFolder, ownList, withPage } from "./virtual-list.browser-harness";
import {
  fastestPass,
  measuredPairs,
  measuredPasses,
  measuredSteps,
  type Pair,
  type Result,
  reference,
  report,
  type Side,
  sidesOf,
  stepTimes,
} from "./virtual-list-comparison";
import { checkVirtualScrollBudget, timeScroll } from "./virtual-list-scroll.browser-harness";

const git = (folder: string, ...args: string[]) => {
  const result = Bun.spawnSync(["git", "-C", folder, ...args]);
  if (!result.success) throw new Error(`git ${args[0]} failed in ${folder}: ${result.stderr}`);
  return result.stdout.toString().trim();
};

/** The folder of the reference. Anything but a complete checkout of exactly that commit is refused. */
const referenceFolder = () => {
  const folder = process.env.VIRTUAL_LIST_REFERENCE;
  if (!folder || !existsSync(folder)) throw new Error("VIRTUAL_LIST_REFERENCE names no folder with the reference.");
  const root = realpathSync(git(folder, "rev-parse", "--show-toplevel"));
  if (root === realpathSync(ownFolder)) throw new Error("VIRTUAL_LIST_REFERENCE is the current checkout, so nothing would be compared.");
  const commit = git(root, "rev-parse", "HEAD");
  if (commit !== reference) throw new Error(`VIRTUAL_LIST_REFERENCE holds ${commit} instead of the reference ${reference}.`);
  if (git(root, "status", "--porcelain", "--untracked-files=no")) throw new Error("The reference has changed files.");
  for (const part of ["node_modules", "packages/ui/dist"])
    if (!existsSync(resolve(root, part))) throw new Error(`The reference has no ${part}: install and build it first.`);
  return root;
};

/** Tells two builds apart in the log. The script also names the folder it was built in. */
const builtAs = (list: BuiltList) => `styles \`${Bun.hash(list.css).toString(16)}\`, script \`${Bun.hash(list.client).toString(16)}\``;

let lists: Record<Side, BuiltList>;
const notes: string[] = [];
beforeAll(async () => {
  lists = { current: ownList, reference: await buildList(referenceFolder()) };
  notes.push(
    `${browserName} on ${cpus()[0]?.model.trim()}, ${cpus().length} threads`,
    `Current: \`${git(ownFolder, "rev-parse", "HEAD")}\`, ${builtAs(lists.current)}`,
    `Reference: \`${reference}\`, ${builtAs(lists.reference)}`,
  );
  for (const note of notes) console.info(note);
}, launchHookMs);

const scenes = [1440, 390].flatMap((width) =>
  (["list", "table"] as const).map((mode) => {
    const list = `${mode === "list" ? "List" : "Table"} at ${width} px`;
    const all: Pair[] = [];
    const slowest: Pair[] = [];
    const results: Result[] = [
      { list, steps: "all steps", pairs: all },
      { list, steps: "slowest 5 %", pairs: slowest },
    ];
    return { mode, width, list, all, slowest, results };
  }),
);

afterAll(() => {
  const { markdown } = report(
    scenes.flatMap((scene) => scene.results),
    notes,
  );
  console.info(markdown);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Scroll time of long lists, ${browserName}\n\n${markdown}`);
});

for (const { mode, width, list } of scenes)
  test(`${list}: 2,000 real frames keep bounded DOM, scroll work and memory`, async () => {
    await withPage({ mode, initial: 50, total: 10000 }, (page) => checkVirtualScrollBudget(page, mode, width, "real"), width);
  }, 120_000);

for (const { mode, width, list, all, slowest, results } of scenes)
  test(`${list}: a scroll step takes no longer than in the reference`, async () => {
    for (let pair = 0; pair < measuredPairs; pair++) {
      const passes: Record<Side, number[][]> = { current: [], reference: [] };
      for (let pass = 0; pass < measuredPasses; pass++)
        for (const side of sidesOf(pair, pass)) passes[side].push(await timeScroll(lists[side], mode, width, measuredSteps));
      const current = stepTimes(fastestPass(passes.current));
      const before = stepTimes(fastestPass(passes.reference));
      all.push({ current: current.all, reference: before.all });
      slowest.push({ current: current.slowest, reference: before.slowest });
      console.info(`${list}, pair ${pair + 1}, ms per step`, JSON.stringify({ current, reference: before }));
    }
    expect(report(results, []).failures).toEqual([]);
  }, 600_000);
