import { readFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { join } from "node:path";
import { heavySlots } from "../heavy-lock";
import { workspacePackages } from "../workspace";
import { capture, type Finding, type Rule } from "./rule";

type PackageJson = { name?: string; scripts?: Record<string, string> };

/** A diagnostic `tsc` reports at a position in an application's TypeScript source. */
const PACKAGE_SOURCE_DIAGNOSTIC = /^(?:packages|apps)\/[^(\s]+\.tsx?\(\d+,\d+\): error TS\d+: /;

/**
 * What `tsc -p tests/tsconfig.json` leaves for the rule to report, or `null` when the root tests pass.
 *
 * The root tests import application sources whose `@/` aliases only their own workspace resolves, so `tsc` reports
 * those imports as missing in the application's file, and each workspace's typecheck already checks that file.
 * Only such diagnostics are ignored, and only when `tsc` exits with its diagnostics status 1. Everything else counts:
 * a diagnostic in a root test, a configuration or global error, any other output, any other exit status.
 *
 * The coverage across packages is partial: a type behind an unresolved alias is `any` where a root test uses it
 * (Spaces' `CreateItem` from `@/contracts`, for example), so a change to such a type escapes this check.
 */
export const rootTestsFailure = (code: number, output: string): string | null => {
  if (code === 0) return null;
  const blocks = output
    .split(/\n(?=\S)/)
    .map((block) => block.trimEnd())
    .filter(Boolean);
  if (code !== 1 || blocks.length === 0) return output || "no output";
  const reported = blocks.filter((block) => !PACKAGE_SOURCE_DIAGNOSTIC.test(block));
  return reported.length > 0 ? reported.join("\n") : null;
};

/**
 * Runs every workspace's own `typecheck` script, then the root `tests/` folder, which belongs to no workspace.
 * Workspaces whose typecheck (or its `pre` hook) builds shared output run first and alone; the rest run
 * in parallel, bounded by the machine's memory. Output is printed as the workspace produced it.
 */
export const rule: Rule = {
  name: "typecheck",
  description: "Each workspace's typecheck script",
  run: async ({ workspaceRoot }) => {
    const workspaces = workspacePackages(workspaceRoot).flatMap((workspace) => {
      const pkg = JSON.parse(readFileSync(join(workspaceRoot, workspace, "package.json"), "utf8")) as PackageJson;
      const script = pkg.scripts?.typecheck;
      if (!script) return [];
      const builds = /\bbuild\b/.test(`${pkg.scripts?.pretypecheck ?? ""} ${script}`);
      return [{ workspace, name: pkg.name ?? workspace, builds }];
    });

    const findings: Finding[] = [];
    const check = async ({ workspace, name }: { workspace: string; name: string }) => {
      const { code, output } = await capture(["bun", "run", "--cwd", workspace, "typecheck"], { cwd: workspaceRoot });
      if (code !== 0)
        findings.push({ file: join(workspaceRoot, workspace), message: `${name} typecheck failed (exit ${code})\n${output}` });
    };

    const checkRootTests = async () => {
      const tsc = join(workspaceRoot, "node_modules", ".bin", "tsc");
      const { code, output } = await capture([tsc, "--checkers", "2", "-p", "tests/tsconfig.json", "--noEmit", "--pretty", "false"], {
        cwd: workspaceRoot,
      });
      const failure = rootTestsFailure(code, output);
      if (failure !== null)
        findings.push({ file: join(workspaceRoot, "tests"), message: `root tests typecheck failed (exit ${code})\n${failure}` });
    };

    for (const entry of workspaces.filter((entry) => entry.builds)) await check(entry);

    const queue = [checkRootTests, ...workspaces.filter((entry) => !entry.builds).map((entry) => () => check(entry))];
    // One type checker takes up to about 2 GiB; budget 8 GiB per parallel workspace
    // from this run's share of memory, since CLOUD_HEAVY_SLOTS heavy runs may run at once.
    const parallel = Math.max(1, Math.min(cpus().length, queue.length, Math.floor(totalmem() / heavySlots() / 2 ** 33)));
    const workers = Array.from({ length: parallel }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await next();
    });
    await Promise.all(workers);

    return findings.toSorted((a, b) => (a.file ?? "").localeCompare(b.file ?? ""));
  },
};
