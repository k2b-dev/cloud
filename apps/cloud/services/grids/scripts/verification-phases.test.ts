import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { listBrowserFiles } from "../../../../../scripts/run-tests";
import { selectPhases } from "./verification";
import { assertPhaseCoverage, verificationPhases } from "./verification-phases";

test("every Grids test file runs in exactly one certification phase", async () => {
  const phases = await verificationPhases(resolve(import.meta.dir, "../../../../.."));
  const phase = (name: string) => phases.find((candidate) => candidate.name === name)!;
  expect(phase("browser-navigation").files).toEqual([resolve(import.meta.dir, "../src/frontend/v2/page-swap.browser.test.ts")]);
  expect(phase("transfers").files).toEqual([resolve(import.meta.dir, "../src/v2/transfers.integration.test.ts")]);
  expect(phase("transfers").flags).not.toContain("./apps/cloud/services/grids/scripts/verify-sync-preload.ts");
  expect(phase("files").files).toContain(resolve(import.meta.dir, "../src/v2/file-capabilities.integration.test.ts"));
  expect(phase("files").flags).not.toContain("./apps/cloud/services/grids/scripts/verify-sync-preload.ts");
  for (const candidate of phases) {
    expect(candidate.flags.includes("./apps/cloud/services/grids/test/app-events-preload.ts")).toBe(true);
    expect(candidate.flags.includes("./apps/cloud/services/grids/src/frontend/v2/_harness/ssr-test-plugin.ts")).toBe(true);
  }
});

test("the three CI jobs cover every file once and share the browser work outside the database job", async () => {
  const root = resolve(import.meta.dir, "../../../../..");
  const grids = resolve(root, "apps/cloud/services/grids");
  const phases = await verificationPhases(root);
  const browser = new Set((await listBrowserFiles(grids)).map((file) => resolve(grids, file)));
  const jobs = [1, 2, 3].map((index) => selectPhases(phases, { shard: `${index}/3` }));
  const files = jobs.map((job) => job.flatMap((phase) => phase.files));
  expect(files.flat().sort()).toEqual(phases.flatMap((phase) => phase.files).sort());
  for (const job of jobs) {
    const hasDatabase = job.some((phase) => phase.name === "database-and-standard");
    const hasBrowser = job.some((phase) => phase.files.some((file) => browser.has(file)));
    expect(hasBrowser).toBe(!hasDatabase);
  }
});

test("suites that bind their own Sync run without the process Sync preload", async () => {
  const phases = await verificationPhases(resolve(import.meta.dir, "../../../../.."));
  const owners = phases.flatMap((phase) =>
    phase.files
      .filter((file) => /await startGridsTestSync\(/.test(readFileSync(file, "utf8")))
      .map((file) => ({ file, flags: phase.flags })),
  );
  expect(owners.map(({ file }) => file)).toContain(resolve(import.meta.dir, "../src/v2/destruction-jobs.integration.test.ts"));
  expect(owners.filter(({ flags }) => flags.includes("./apps/cloud/services/grids/scripts/verify-sync-preload.ts"))).toEqual([]);
});

// A file that binds a database of its own and starts Core identity for a real session (a page route) cannot share a
// process: the session then misses and the next file reads the dropped database. Each such file runs alone.
test("a page route test with a database of its own and a real session runs in a phase of its own", async () => {
  const phases = await verificationPhases(resolve(import.meta.dir, "../../../../.."));
  const alone = phases.flatMap((phase) =>
    phase.files
      .filter((file) => {
        const source = readFileSync(file, "utf8");
        return (
          /^(?:import |await import\()"[./]*scripts\/fixtures\/authorization-preload"\)?;$/m.test(source) &&
          /await useMigratedDatabase\(/.test(source)
        );
      })
      .map((file) => ({ file, phase: phase.name, files: phase.files.length })),
  );
  expect(alone.map((entry) => entry.file)).toContain(resolve(import.meta.dir, "../src/frontend/v2/bases/entry-route.integration.test.ts"));
  expect(alone.map((entry) => entry.file)).toContain(resolve(import.meta.dir, "../src/api/base-service-accounts.integration.test.ts"));
  expect(alone.filter((entry) => entry.files !== 1)).toEqual([]);
});

test("phase coverage rejects files that run in no phase or twice, empty phases and missing files", () => {
  const files = [import.meta.path, resolve(import.meta.dir, "verification-phases.ts")];
  expect(() => assertPhaseCoverage(files, [{ name: "a", files }])).not.toThrow();
  expect(() => assertPhaseCoverage(files, [{ name: "a", files: [files[0]!] }])).toThrow("verification-phases.ts runs in no phase");
  expect(() =>
    assertPhaseCoverage(files, [
      { name: "a", files },
      { name: "b", files: [files[1]!] },
    ]),
  ).toThrow("verification-phases.ts runs in phases a, b");
  expect(() =>
    assertPhaseCoverage(files, [
      { name: "a", files },
      { name: "b", files: [] },
    ]),
  ).toThrow("phase b has no test files");
  expect(() => assertPhaseCoverage(files, [{ name: "a", files: [...files, "/missing/gone.test.ts"] }])).toThrow(
    "/missing/gone.test.ts is listed in phase a but does not exist",
  );
});
