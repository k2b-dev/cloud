import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { assertPhaseCoverage, verificationPhases } from "./verification-phases";

test("every Grids test file runs in exactly one certification phase, behavior tests with browser conditions", async () => {
  const phases = await verificationPhases(resolve(import.meta.dir, "../../.."));
  const phase = (name: string) => phases.find((candidate) => candidate.name === name)!;
  const behavior = /\.behavior\.test\.tsx?$/;
  expect(phase("machine-authority").files).toEqual([resolve(import.meta.dir, "../src/api/workflow-machine-authority.integration.test.ts")]);
  expect(phase("machine-authority").flags).not.toContain("./packages/grids/scripts/verify-sync-preload.ts");
  expect(phase("transfers").files).toEqual([resolve(import.meta.dir, "../src/v2/transfers.integration.test.ts")]);
  expect(phase("transfers").flags).not.toContain("./packages/grids/scripts/verify-sync-preload.ts");
  expect(phase("evidence-exports").files).toContain(resolve(import.meta.dir, "../src/v2/file-capabilities.integration.test.ts"));
  expect(phase("evidence-exports").flags).not.toContain("./packages/grids/scripts/verify-sync-preload.ts");
  expect(phase("dom").files.length).toBeGreaterThan(0);
  expect(phase("dom").files.every((file) => behavior.test(file))).toBe(true);
  expect(phase("dom").flags).toContain("--conditions=browser");
  for (const candidate of phases) {
    expect(candidate.flags.includes("./packages/grids/test/app-events-preload.ts")).toBe(
      !["workflow-kernel", "browser-bundle", "dom"].includes(candidate.name),
    );
  }
  for (const other of phases.filter((candidate) => candidate.name !== "dom")) {
    expect(other.files.filter((file) => behavior.test(file))).toEqual([]);
  }
});

// A file that binds a database of its own and starts Core identity for a real session (a page route) cannot share a
// process: the session then misses and the next file reads the dropped database. Each such file runs alone.
test("a page route test with a database of its own and a real session runs in a phase of its own", async () => {
  const phases = await verificationPhases(resolve(import.meta.dir, "../../.."));
  const alone = phases.flatMap((phase) =>
    phase.files
      .filter((file) => {
        const source = readFileSync(file, "utf8");
        return /^import "[./]*scripts\/fixtures\/authorization-preload";$/m.test(source) && /await useMigratedDatabase\(/.test(source);
      })
      .map((file) => ({ file, phase: phase.name, files: phase.files.length })),
  );
  expect(alone.map((entry) => entry.file)).toContain(resolve(import.meta.dir, "../src/frontend/v2/bases/entry-route.integration.test.ts"));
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
