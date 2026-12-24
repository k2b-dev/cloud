import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The port check of the k2b-ui skill is what an agent runs in an app before it ports a mockup. It compares the installed
// version with the package the skill ships in and looks for its public declarations. A prerelease of the minimum itself
// once passed, because the check cut the suffix off before it compared.
const script = join(import.meta.dir, "../skills/k2b-ui/port/check.mjs");
const minimum: string = (await Bun.file(join(import.meta.dir, "../package.json")).json()).version;
const [major = 0, minor = 0, patch = 0] = minimum.split(/[-+]/)[0]!.split(".").map(Number);

// one folder for the run, an application per call, removed with the run
const fixtures = mkdtempSync(join(tmpdir(), "k2-port-check-"));
afterAll(() => rmSync(fixtures, { recursive: true, force: true }));
let calls = 0;

const check = (version: string, declared = ["v2/index.d.ts", "v2/list-query.d.ts"]) => {
  const app = join(fixtures, `app-${++calls}`);
  const ui = join(app, "node_modules", "@k2b", "ui");
  mkdirSync(join(ui, "dist", "v2"), { recursive: true });
  writeFileSync(
    join(ui, "package.json"),
    JSON.stringify({
      name: "@k2b/ui",
      version,
      exports: { "./v2": { types: "./dist/v2/index.d.ts" }, "./v2/list-query": { types: "./dist/v2/list-query.d.ts" } },
    }),
  );
  for (const file of declared) writeFileSync(join(ui, "dist", file), "export {};\n");
  const run = Bun.spawnSync(["node", script], { cwd: app, stdout: "pipe", stderr: "pipe" });
  return { code: run.exitCode, text: `${run.stdout.toString()}${run.stderr.toString()}` };
};

test("the minimum and every later version are ready, a later prerelease too", () => {
  for (const version of [minimum, `${major}.${minor}.${patch + 1}`, `${major}.${minor + 1}.0-rc.1`, `${major + 1}.0.0`]) {
    const result = check(version);
    expect(result.text).toContain(`Found @k2b/ui ${version} declarations.`);
    expect(result.code).toBe(0);
  }
});

test("an older version and a prerelease of the minimum are too old", () => {
  for (const version of ["0.67.0", `${major}.${minor - 1}.9`, `${major}.${minor}.${patch}-rc.1`]) {
    const result = check(version);
    expect(result.text).toContain(`requires @k2b/ui ${minimum} or newer. Found ${version}.`);
    expect(result.code).toBe(1);
  }
});

test("a public entry without its declarations is named", () => {
  const result = check(minimum, ["v2/index.d.ts"]);
  expect(result.text).toContain("Missing public declarations for @k2b/ui/v2/list-query.");
  expect(result.code).toBe(1);
});
