import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

/**
 * A ratchet for the guard against memos made outside any owner (`ownerless-guard.ts`): the browser test files that
 * still make such a memo are listed in `ownerless-known.txt`, one path from the repository per line, sorted. The
 * launcher counts every report of the guard for the running test file, whoever collects the page's errors, and decides
 * when the test closes its browser, through `launchBrowser`'s browser or the one a page names:
 * - a listed file reports its memos in the test log and passes;
 * - any other file fails on one (and `pageErrors` fails the test that made it at once);
 * - a listed file that made none fails until it leaves the list, after a run of the whole file; a run filtered by test
 *   name only says so in the log.
 * So the list only shrinks; once it is empty, it and this module go, and the guard fails every file (follow-up of
 * #5338).
 */
export const createOwnerlessRatchet = (
  known: ReadonlySet<string>,
  current: () => string,
  filtered: () => boolean,
  report: (line: string) => void,
  selfTests: ReadonlySet<string> = new Set(),
) => {
  const seen = new Map<string, string[]>();
  return {
    /** A report of the guard on a page of the running test file. */
    found(stack: string) {
      const file = current();
      const stacks = seen.get(file) ?? [];
      stacks.push(stack);
      seen.set(file, stacks);
      if (known.has(file)) report(`known memo outside an owner in ${file} (packages/ui/test/ownerless-known.txt): ${stack}`);
    },
    /** The guard's own tests only: takes back the `count` memos a test made on purpose and checked. */
    consume(count: number) {
      const stacks = seen.get(current()) ?? [];
      if (!selfTests.has(current())) throw new Error(`${current()} is no test of the guard itself; it cannot consume memos`);
      if (stacks.length < count) throw new Error(`${current()} made ${stacks.length} memo(s) outside an owner, not ${count}`);
      stacks.splice(stacks.length - count, count);
    },
    /** Whether the running test file is listed: its memos are reported, not failed. */
    known: () => known.has(current()),
    /** At a browser's close: a file off the list fails on its memos; a listed file without any leaves the list. */
    check() {
      const file = current();
      const stacks = seen.get(file) ?? [];
      if (!known.has(file) && stacks.length > 0)
        throw new Error(`${file} made ${stacks.length} memo(s) outside an owner, first at:\n${stacks[0]}`);
      if (!known.has(file) || stacks.length > 0) return;
      const remove = `${file} made no memo outside an owner: remove it from packages/ui/test/ownerless-known.txt, unless the file ran only partly (test.only)`;
      if (filtered()) report(`${remove} (once a run of the whole file confirms it)`);
      else throw new Error(remove);
    },
  };
};

const listFile = resolve(import.meta.dir, "ownerless-known.txt");
const listed = readFileSync(listFile, "utf8").split("\n").filter(Boolean);
if (listed.join("\n") !== [...new Set(listed)].sort().join("\n")) throw new Error(`${listFile}: one test file per line, sorted, each once`);
const root = resolve(import.meta.dir, "../../..");

/** Whether `bun test` runs only some tests of the file: a name filter on its command line (Linux's /proc). */
const filteredRun = (): boolean => {
  try {
    const args = readFileSync("/proc/self/cmdline", "utf8").split("\0");
    return args.some((arg) => arg === "-t" || arg === "--test-name-pattern" || arg.startsWith("--test-name-pattern=") || arg === "--only");
  } catch {
    return false;
  }
};

/** The ratchet of this test process: the running test file is `Bun.main`. */
export const ownerlessRatchet = createOwnerlessRatchet(
  new Set(listed),
  () => relative(root, Bun.main),
  filteredRun,
  (line) => console.warn(line),
  new Set(["packages/ui/src/v2/owner-guard.browser.test.ts", "packages/cloud/test/ownerless-island/ownerless-island.browser.test.ts"]),
);
