import { afterAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The port check of the k2b-ui skill is what an agent runs in an app before it ports a mockup. It compares the installed
// version with the earliest one the recipes are verified with and searches the v2 declarations for names. A prerelease of
// the minimum itself once passed, because the check cut the suffix off before it compared.
const script = join(import.meta.dir, "../skills/k2b-ui/port/check.mjs");
const names = "Workspace, Nav, Pane, Bar, Canvas, Mark, Menu, Dialog, Chip, Facts, attachWorkspaces";

// one folder for the run, an application per call, removed with the run
const fixtures = mkdtempSync(join(tmpdir(), "k2-port-check-"));
afterAll(() => rmSync(fixtures, { recursive: true, force: true }));
let calls = 0;

const check = (version: string, declared = names) => {
  const app = join(fixtures, `app-${++calls}`);
  const ui = join(app, "node_modules", "@k2b", "ui");
  mkdirSync(join(ui, "dist", "v2"), { recursive: true });
  writeFileSync(
    join(ui, "package.json"),
    JSON.stringify({
      name: "@k2b/ui",
      version,
      exports: { "./v2": { types: "./dist/v2/index.d.ts" }, "./v2/list-query": "./dist/v2/list-query.js" },
    }),
  );
  writeFileSync(
    join(ui, "dist", "v2", "index.d.ts"),
    `export declare const ${declared}: unknown;\nexport type ChipProps = { quiet?: boolean; state: "neutral" };\n`,
  );
  const run = Bun.spawnSync(["node", script], { cwd: app, stdout: "pipe", stderr: "pipe" });
  return { code: run.exitCode, text: `${run.stdout.toString()}${run.stderr.toString()}` };
};

test("the minimum and every later version are ready, a later prerelease too", () => {
  for (const version of ["0.71.0", "0.71.1", "0.72.0-rc.1", "1.0.0"]) {
    const result = check(version);
    expect(result.text).toContain(`Ready to port: @k2b/ui ${version}`);
    expect(result.code).toBe(0);
  }
});

test("an older version and a prerelease of the minimum are too old", () => {
  for (const version of ["0.67.0", "0.70.9", "0.71.0-rc.1"]) {
    const result = check(version);
    expect(result.text).toContain(`@k2b/ui ${version} is too old`);
    expect(result.code).toBe(1);
  }
});

test("a name the declarations do not hold is named, and the message claims no export", () => {
  const result = check("0.71.0", names.replace("Canvas, ", ""));
  expect(result.text).toContain("names no Canvas in its v2 declarations");
  expect(result.code).toBe(1);
  expect(check("0.71.0").text).toContain("its v2 declarations name the frame parts");
});
