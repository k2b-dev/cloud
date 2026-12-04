import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";

/**
 * A ratchet for the guard against memos made outside any owner (`ownerless-guard.ts`): the browser test files that
 * still make such a memo are listed in `ownerless-known.txt`, one path from the repository per line, sorted. A listed
 * file only reports its memos in the test log; any other file fails its test on one, and a listed file that makes none
 * fails at its browser's close until it leaves the list. So the list only shrinks; once it is empty, it and this
 * module go, and the guard fails every file (follow-up of #5338).
 */
export const ownerlessMessage = "computations created outside a createRoot";

/** The ratchet over the files `known` names, for the test file `current()` runs. */
export const createOwnerlessRatchet = (known: ReadonlySet<string>, current: () => string, report: (line: string) => void) => {
  const seen = new Set<string>();
  return {
    /** A page's error: noted when it is such a memo, whichever file and whether or not the test collects errors. */
    note(message: string) {
      if (message.includes(ownerlessMessage)) seen.add(current());
    },
    /** Whether a collected page error is such a memo in a listed file: reported in the log instead of failing. */
    known(message: string, stack?: string): boolean {
      if (!message.includes(ownerlessMessage) || !known.has(current())) return false;
      seen.add(current());
      report(`known memo outside an owner in ${current()} (packages/ui/test/ownerless-known.txt): ${stack ?? message}`);
      return true;
    },
    /** At a browser's close: a listed file that made no such memo has to leave the list. */
    check() {
      const file = current();
      if (known.has(file) && !seen.has(file))
        throw new Error(`${file} made no memo outside an owner: remove it from packages/ui/test/ownerless-known.txt`);
    },
  };
};

const listFile = resolve(import.meta.dir, "ownerless-known.txt");
const listed = readFileSync(listFile, "utf8").split("\n").filter(Boolean);
if (listed.join("\n") !== [...new Set(listed)].sort().join("\n")) throw new Error(`${listFile}: one test file per line, sorted, each once`);
const root = resolve(import.meta.dir, "../../..");

/** The ratchet of this test process: the running test file is `Bun.main`. */
export const ownerlessRatchet = createOwnerlessRatchet(
  new Set(listed),
  () => relative(root, Bun.main),
  (line) => console.warn(line),
);
