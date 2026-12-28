// Explicit entry point: nightly runs this file; ordinary unit discovery excludes test fixtures.
// Needs VIRTUAL_LIST_REFERENCE, a checkout of the reference in its own folder, installed and built.
import { afterAll, beforeAll, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync, realpathSync } from "node:fs";
import { cpus } from "node:os";
import { resolve } from "node:path";
import { browserName } from "./browser";
import { launchHookMs } from "./browser-budget";
import { type BuiltList, buildList, ownFolder, withPage } from "./virtual-list.browser-harness";
import { comparisonJob, reference } from "./virtual-list-comparison";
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

const job = comparisonJob({
  folders: () => ({ current: ownFolder, reference: referenceFolder() }),
  build: buildList,
  stylesIn: (folder) => readFileSync(resolve(folder, "packages/ui/src/v2/v2.css"), "utf8"),
  check: ({ mode, width }) =>
    withPage({ mode, initial: 50, total: 10000 }, (page) => checkVirtualScrollBudget(page, mode, width, "real"), width),
  measure: timeScroll,
});

const notes: string[] = [];
beforeAll(async () => {
  const states = await job.prepare();
  notes.push(
    `${browserName} on ${cpus()[0]?.model.trim()}, ${cpus().length} threads`,
    `Current: \`${git(states.current.folder, "rev-parse", "HEAD")}\`, ${builtAs(states.current)}`,
    `Reference: \`${reference}\`, ${builtAs(states.reference)}`,
  );
  if (git(states.current.folder, "rev-parse", "HEAD") === reference)
    notes.push("A trial: the reference compared with itself, which only shows how far two equal lists move apart.");
  for (const note of notes) console.info(note);
}, 2 * launchHookMs);

// Fails the run when a list is missing, even if every test that ran has passed.
afterAll(() =>
  job.finish(notes, (markdown) => {
    console.info(markdown);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Scroll time of long lists, ${browserName}\n\n${markdown}`);
  }),
);

for (const { name, run, timeout } of job.tests) test(name, run, timeout);
