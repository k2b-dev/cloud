import { onTestFinished, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { slowTestMs } from "./browser-budget";

const launcher = join(import.meta.dir, "browser.ts");
/** Tests of the limit itself set a short one, so that none of them waits for the real one. */
const limitMs = Number(process.env.TEST_BROWSER_LIMIT_MS) || slowTestMs;

type Loaded = { files: string[]; takesLauncher: boolean };
const loaded = new Map<string, Loaded>();

/** What `file` loads from this repository, without packages and without imports of types. */
const loadedBy = (file: string): Loaded => {
  const known = loaded.get(file);
  if (known) return known;
  const found: Loaded = { files: [], takesLauncher: false };
  loaded.set(file, found);
  let source: string;
  let imports: { path: string }[];
  try {
    source = readFileSync(file, "utf8").replace(/^#!.*/, "");
    imports = new Bun.Transpiler({ loader: file.endsWith("x") ? "tsx" : "ts" }).scanImports(source);
  } catch {
    // Only a plugin knows the file, or it is not valid code. This scan chooses a limit and never breaks a test file:
    // whoever loads the file gets the error.
    return found;
  }
  for (const { path } of imports) {
    if (!path.startsWith(".") && !path.startsWith("/")) continue;
    let target: string;
    try {
      // Absolute, because a plugin that resolves too, such as the one for islands, expects the importing file and not its folder.
      target = Bun.resolveSync(resolve(dirname(file), path), dirname(file));
    } catch {
      // A file that a build writes later.
      continue;
    }
    if (target === launcher) found.takesLauncher ||= /\blaunchBrowser\b|\bexport \* from\b/.test(source);
    else if (/\.[cm]?[jt]sx?$/.test(target)) found.files.push(target);
  }
  return found;
};

/** Whether `test`, or a file that it loads, takes `launchBrowser` from the launcher. Its other helpers need no browser. */
export const startsBrowser = (test: string): boolean => {
  // The loop also visits what is added on the way, so the files nearest to the test come first.
  const files = new Set([test]);
  for (const file of files) {
    const { files: next, takesLauncher } = loadedBy(file);
    if (takesLauncher) return true;
    for (const path of next) files.add(path);
  }
  return false;
};

/** A script such as `v2-preview.ts` also loads the launcher. Bun says so only in the errors of its test functions. */
const underBunTest = (): boolean => {
  try {
    onTestFinished(() => {});
    return true;
  } catch (error) {
    return !String(error).includes("outside of the test runner");
  }
};

/**
 * Gives every test and hook that names no limit 30 s, in each file that starts a browser; every other file keeps Bun's 5 s.
 * The launcher calls this as it loads, so a package, a script or a run needs nothing of its own (#6799).
 *
 * Bun takes a default from `setDefaultTimeout()` only for the file that it loads right then, and without `--isolate` the
 * launcher loads once for all files of a process. So the call here reaches the first file, and a listener on the resolving
 * of test files reaches the later ones: Bun asks it for every test file just before it loads that file. It resolves
 * nothing itself. A limit that a test names, or a `setDefaultTimeout()` in its file, comes later and wins.
 */
export const limitBrowserTests = (): void => {
  if (!underBunTest()) return;
  const limit = (test: string) => {
    if (startsBrowser(test)) setDefaultTimeout(limitMs);
  };
  limit(Bun.main);
  Bun.plugin({
    name: "browser-test-limit",
    setup(build) {
      build.onResolve({ filter: /\.[cm]?[jt]sx?$/ }, ({ path, importer }) => {
        if (!importer) limit(path);
        return undefined;
      });
    },
  });
  // `scripts/run-tests.ts` stops a run over its time budget with SIGTERM, and Bun names a test only once it ended. An
  // error outside every call ends the running test, so the log names it; the process then ends as it did before.
  process.once("SIGTERM", () => {
    setTimeout(() => process.exit(143), 100);
    throw new Error("The run was stopped (SIGTERM) while this test was still running.");
  });
};
