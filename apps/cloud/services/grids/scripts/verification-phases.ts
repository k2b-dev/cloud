import { existsSync } from "node:fs";
import { join } from "node:path";
import { listBrowserFiles, listTestFiles } from "../../../../../scripts/run-tests";

export type VerificationPhase = { name: string; files: string[]; flags: string[] };

/**
 * Every certification phase in run order, with absolute file paths. Grids test files that need
 * a process of their own are listed by name. The two browser phases use the same
 * discovery as the workspace runner. Throws when a Grids test file would run in no phase or in several.
 * Kept apart from ./verification.ts, which tests and crash workers import, so they do not load the test runner.
 */
export const verificationPhases = async (root: string): Promise<VerificationPhase[]> => {
  const packageRoot = join(root, "apps/cloud/services/grids");
  const grids = (...files: string[]) => files.map((file) => join(packageRoot, file));
  const viewsRoute = grids("src/frontend/v2/views/views-route.integration.test.ts");
  const entryRoute = grids("src/frontend/v2/bases/entry-route.integration.test.ts");
  const uploadSignIns = grids("src/v2/upload-sign-ins.integration.test.ts");
  const baseServiceAccounts = grids("src/api/base-service-accounts.integration.test.ts");
  const ownSync = grids(
    "src/v2/file-sweep.integration.test.ts",
    "src/v2/file-capabilities.integration.test.ts",
    "src/v2/service-accounts.integration.test.ts",
  );
  const transfers = grids("src/v2/transfers.integration.test.ts");
  const destructions = grids("src/v2/destruction-jobs.integration.test.ts");
  const all = (await listTestFiles(packageRoot)).map((file) => join(packageRoot, file));
  // The three-job matrix assigns phases by position. Keep the two long browser phases on jobs 1 and 2,
  // away from the long database tests on job 3. Group by surface, not by file count: the import,
  // trash, record and table flows together took about half the browser time in the JUnit reports.
  // The navigation harness compiles its own island registry. Other browser fixtures import
  // the same page modules with a different transform, which would reuse their cached island ids.
  const navigation = "src/frontend/v2/page-swap.browser.test.ts";
  const browser = (await listBrowserFiles(packageRoot)).filter((file) => file !== navigation);
  const dataFlow = (file: string) => /^src\/frontend\/v2\/(table|record|transfer|trash)\//.test(file);
  const separate = new Set([
    ...viewsRoute,
    ...entryRoute,
    ...uploadSignIns,
    ...baseServiceAccounts,
    ...ownSync,
    ...transfers,
    ...destructions,
    ...grids(navigation, ...browser),
  ]);
  const standardFlags = ["--timeout", "30000", "--preload", "./apps/cloud/services/grids/scripts/verify-sync-preload.ts"];
  const phases: VerificationPhase[] = [
    // The page route through a real session: it starts Core identity (authorization preload) and owns its process Sync.
    { name: "views-route", files: viewsRoute, flags: ["--timeout", "30000"] },
    // The same for the entry address: a database of its own and a real session, so a process of its own as well.
    { name: "entry-route", files: entryRoute, flags: ["--timeout", "30000"] },
    {
      name: "database-and-standard",
      files: all.filter((file) => !separate.has(file)),
      // These suites include multi-step migrations and history baselines;
      // their timeout is not a single-request latency budget.
      flags: [...standardFlags],
    },
    { name: "browser-navigation", files: grids(navigation), flags: [...standardFlags] },
    // Transfer tests bind and drain their own Sync; the standard preload must not own that process.
    { name: "transfers", files: transfers, flags: ["--timeout", "30000"] },
    // File sweeps, file capabilities and the matrix of service accounts bind and drain their own Sync.
    { name: "files", files: ownSync, flags: ["--timeout", "30000"] },
    { name: "browser-data", files: grids(...browser.filter(dataFlow)), flags: [...standardFlags] },
    { name: "browser-workspace", files: grids(...browser.filter((file) => !dataFlow(file))), flags: [...standardFlags] },
    // Destruction jobs own their worker and Sync lifecycle, including queue-outage fixtures.
    { name: "destruction", files: destructions, flags: ["--timeout", "30000"] },
    // Real sessions and API keys through Core's routes, with a database of its own: a process of its own as well.
    { name: "upload-sign-ins", files: uploadSignIns, flags: ["--timeout", "30000"] },
    { name: "base-service-accounts", files: baseServiceAccounts, flags: ["--timeout", "30000"] },
  ];
  // These processes start in the repository root, so the `bunfig.toml` of Grids does not apply to them.
  const preloads = [
    "./apps/cloud/services/grids/src/frontend/v2/_harness/ssr-test-plugin.ts",
    "./apps/cloud/services/grids/test/app-events-preload.ts",
  ];
  for (const phase of phases) phase.flags.unshift(...preloads.flatMap((file) => ["--preload", file]));
  assertPhaseCoverage(all, phases);
  return phases;
};

/** Fails unless every one of `testFiles` runs in exactly one phase, no phase is empty, and every listed file exists. */
export const assertPhaseCoverage = (testFiles: string[], phases: { name: string; files: string[] }[]): void => {
  const problems: string[] = [];
  const runs = new Map(testFiles.map((file) => [file, [] as string[]]));
  for (const phase of phases) {
    if (!phase.files.length) problems.push(`phase ${phase.name} has no test files`);
    for (const file of phase.files) {
      const names = runs.get(file);
      if (names) names.push(phase.name);
      else if (!existsSync(file)) problems.push(`${file} is listed in phase ${phase.name} but does not exist`);
    }
  }
  for (const [file, names] of runs) {
    if (names.length !== 1) problems.push(`${file} runs in ${names.length ? `phases ${names.join(", ")}` : "no phase"}`);
  }
  if (problems.length) throw new Error(`Grids verification phases must run every test file exactly once:\n${problems.join("\n")}`);
};
