import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { slowTestMs } from "../../packages/ui/test/browser-budget";
import { discoverTestSuites, testPartPrefix } from "../run-tests";
import { workspacePackages } from "../workspace";
import type { Finding, Rule } from "./rule";

/** One way in which tests start: a command in a folder, which runs the test files that are added to its end. */
export type Way = {
  name: string;
  cwd: string;
  command: string[];
  env: Record<string, string>;
  /** The test runner gives every test in this way 30 s on purpose, also one without a browser. */
  raised?: boolean;
};

/** Written here once: a test file with this path in it counts as a browser test for the test runner. */
export const launcher = join(import.meta.dir, "../../packages/ui/test/browser");
/** Stands in for the 30 s, and every probe test takes longer than that and far less than Bun's 5 s. */
export const limitMs = 100;
export const takesMs = 300;
/** What Bun gives a test without a limit, and a test that runs longer, so that Bun names the limit it really has. */
const bunMs = 5_000;
const overBunMs = 8_000;
/** Ends a start that runs something else than the probe. */
const startMs = 60_000;

/** Options of `bun test` that these scripts give with the value as a word of its own. */
const withValue = new Set(["--preload", "-r", "--timeout", "--conditions", "--path-ignore-patterns", "--cwd", "--test-name-pattern", "-t"]);

/** The `bun test` starts of a package script, without the files and ignore patterns that they name. */
export const testStarts = (script: string): { command: string[]; env: Record<string, string> }[] => {
  const starts = script.split(/&&|\|\||;/).flatMap((part) => {
    const words = [...part.matchAll(/'([^']*)'|"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2] ?? match[3]!);
    const env: Record<string, string> = {};
    for (let match = /^(\w+)=(.*)$/.exec(words[0] ?? ""); match; match = /^(\w+)=(.*)$/.exec(words[0] ?? "")) {
      env[match[1]!] = match[2]!;
      words.shift();
    }
    const at = words.indexOf("test");
    if (words[0] !== "bun" || at < 0 || words.slice(1, at).some((word) => !word.startsWith("-"))) return [];
    const command = words.slice(0, at + 1);
    for (let index = at + 1; index < words.length; index += 1) {
      const word = words[index]!;
      if (!word.startsWith("-")) continue;
      const taken = withValue.has(word) ? [word, words[++index]!] : [word];
      if (!word.startsWith("--path-ignore-patterns")) command.push(...taken);
    }
    return [{ command, env }];
  });
  // A script without `bun test` starts it in a file of its own, which runs the files it is given.
  return starts.length > 0 ? starts : [{ command: script.trim().split(/\s+/), env: {} }];
};

/** Every way in which the runner, the scripts of the packages, and a person in a package's folder start tests. */
export const waysToTest = async (root: string): Promise<Way[]> => {
  const ways: Way[] = [];
  for (const dir of [".", ...workspacePackages(root)]) {
    const cwd = join(root, dir);
    ways.push({ name: `bun test <file> in ${dir}`, cwd, command: ["bun", "test"], env: {} });
    if (dir === ".") continue;
    const { scripts = {} } = JSON.parse(readFileSync(join(cwd, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    for (const [script, text] of Object.entries(scripts)) {
      if (script !== "test" && !script.startsWith(testPartPrefix)) continue;
      for (const start of testStarts(text)) ways.push({ name: `${script} of ${dir}`, cwd, ...start });
    }
  }
  for (const [kind, options] of Object.entries({
    "the unit run": { integration: false },
    "the browser run": { integration: false, browser: true },
    "the integration run": { integration: true },
  })) {
    for (const { name, cwd, command } of await discoverTestSuites(root, options)) {
      // A package script stands above, and one for integration tests names the timeout of the integration run.
      if (command[1] === "run") continue;
      const own = command.filter((word) => !/\.test\.tsx?$/.test(word) && !word.startsWith("--path-ignore-patterns"));
      ways.push({ name: `${kind}, ${name}`, cwd, command: own, env: {}, raised: options.browser || options.integration });
    }
  }
  return ways;
};

/** Ways that start Bun with the same options and preloads, so one probe speaks for all of them. */
const sameStart = (ways: Way[]): Way[][] => {
  const groups = new Map<string, Way[]>();
  for (const way of ways) {
    const moved = way.command.find((word) => word.startsWith("--cwd="))?.slice("--cwd=".length);
    const folder = moved ? resolve(way.cwd, moved) : way.cwd;
    const config = join(folder, "bunfig.toml");
    const { test } = (existsSync(config) ? Bun.TOML.parse(readFileSync(config, "utf8")) : {}) as { test?: { preload?: string[] } };
    const words = way.command.filter((word) => !word.startsWith("--cwd="));
    const key = JSON.stringify([
      (test?.preload ?? []).map((path) => resolve(folder, path)),
      words.map((word, index) => (words[index - 1] === "--preload" ? resolve(folder, word) : word)),
      way.env,
      way.raised ?? false,
      // a script that starts Bun in a file of its own
      words.includes("test") ? "" : way.cwd,
    ]);
    groups.set(key, [...(groups.get(key) ?? []), way]);
  }
  return [...groups.values()];
};

/** Files that only look at their limits. None of them starts a browser, but taking `launchBrowser` makes a browser test. */
const launches = (from: string) => `import { launchBrowser } from ${JSON.stringify(from)};\nvoid launchBrowser;\n`;
const probeFile = (name: string, imports = "", ms = takesMs) =>
  `import { test } from "bun:test";\n${imports}test(${JSON.stringify(name)}, () => Bun.sleep(${ms}));\n`;
/** A plain file before, between and after browser files, in one process: that is how a package without `--isolate` runs. */
export const probes: Record<string, string> = {
  "1.test.ts": probeFile("plain, first"),
  "2.test.ts": probeFile("browser, first", launches(launcher)),
  "3.test.ts": probeFile("plain, after a browser test"),
  "4.test.ts": probeFile("browser, later", launches(launcher)),
  "5.test.ts": probeFile("browser, through a helper", launches("./helper")),
  "6.test.ts": probeFile("plain, last"),
};

/** The same, and the first plain test shows its real limit. A `--timeout` or a preload of a package reaches that one too. */
const measuringProbes = { ...probes, "1.test.ts": probeFile("plain, first", "", overBunMs) };

/** Runs test files in one way, in the order given, and returns the tests that failed, and the limit of each that ran into it. */
export const startTests = async ({ cwd, command, env }: Omit<Way, "name">, files: Record<string, string>) => {
  const folder = mkdtempSync(join(tmpdir(), "cloud-browser-test-limit-"));
  try {
    writeFileSync(join(folder, "helper.ts"), `export { launchBrowser } from ${JSON.stringify(launcher)};\n`);
    for (const [name, source] of Object.entries(files)) writeFileSync(join(folder, name), source);
    const child = Bun.spawn([process.execPath, ...command.slice(1), ...Object.keys(files).map((name) => join(folder, name))], {
      cwd,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("CLOUD_TEST_"))),
        BUN_OPTIONS: "--no-env-file",
        ...env,
        TEST_BROWSER_LIMIT_MS: String(limitMs),
      },
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      timeout: startMs,
      killSignal: "SIGKILL",
    });
    const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    const output = `${stdout}\n${stderr}`;
    return {
      failed: Array.from(output.matchAll(/^\(fail\) (.*?) \[[^\]\r\n]*\]\r?$/gm), (match) => match[1]!),
      limits: new Map(
        Array.from(output.matchAll(/^\(fail\) (.*?) \[[^\]\r\n]*\]\r?\n.*timed out after (\d+)ms/gm), (match) => [
          match[1]!,
          Number(match[2]),
        ]),
      ),
      passed: Number(/^ (\d+) pass\r?$/m.exec(output)?.[1] ?? 0),
      output,
    };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
};

/** What is wrong with the limits of one way, or nothing. */
const wrongLimits = async (way: Way): Promise<string | undefined> => {
  const { failed, limits, passed, output } = await startTests(way, way.raised ? probes : measuringProbes);
  const names = Object.values(probes).map((source) => /test\("([^"]+)"/.exec(source)![1]!);
  if (failed.length + passed !== names.length)
    return `ran ${failed.length + passed} of the ${names.length} probe tests, so nobody knows the limits there:\n${output.trim().split("\n").slice(-15).join("\n")}`;
  const unlimited = names.filter((name) => name.startsWith("browser") && !failed.includes(name));
  const plain = limits.get("plain, first");
  const limited = names.filter((name) => name.startsWith("plain") && limits.get(name) === limitMs);
  if (unlimited.length > 0)
    return `a test that starts a browser does not get its ${slowTestMs / 1000} s from packages/ui/test/browser-test-limit.ts (${unlimited.join("; ")})`;
  if (limited.length > 0) return `a test without a browser gets the limit of a browser test (${limited.join("; ")})`;
  if (!way.raised && plain !== bunMs)
    return `a test without a browser has ${plain === undefined ? "more than" : `${plain} ms instead of`} Bun's ${bunMs / 1000} s; only a test that is slow for a reason names a longer limit, and it does so itself`;
  return undefined;
};

/** Probes that run at once. */
const parallel = 4;

/**
 * Starts a few probe tests in every way in which a package of this repository starts tests, and looks at the limit that
 * each of them really has: `slowTestMs` in a file that starts a browser, Bun's 5 s in every other one (#6799). Only the browser
 * and the integration run of `scripts/run-tests.ts` give every test `slowTestMs`.
 */
export const rule: Rule = {
  name: "browser-test-limit",
  description:
    "In every way tests start, a browser test without a limit of its own gets 30 s, and every other test keeps Bun's 5 s outside the runs that raise it on purpose",
  run: async ({ workspaceRoot }) => {
    const findings: Finding[] = [];
    const groups = sameStart(await waysToTest(workspaceRoot));
    const next = groups.values();
    const work = async () => {
      for (const ways of next) {
        const wrong = await wrongLimits(ways[0]!);
        if (!wrong) continue;
        const names = ways.map((way) => way.name);
        const more = names.length > 5 ? ` and ${names.length - 5} more` : "";
        findings.push({ message: `${names.slice(0, 5).join(", ")}${more}: ${wrong}` });
      }
    };
    await Promise.all(Array.from({ length: parallel }, work));
    return findings;
  },
};
