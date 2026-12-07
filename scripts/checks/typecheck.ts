import { readFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { join } from "node:path";
import { heavySlots } from "../heavy-lock";
import { workspacePackages } from "../workspace";
import { capture, type Finding, type Rule } from "./rule";

type PackageJson = { name?: string; scripts?: Record<string, string> };

/**
 * The diagnostics of `tsc -p tests/tsconfig.json` that lie in the root tests. Those tests reach into application
 * sources whose `@/` aliases only their own workspace resolves; each workspace's typecheck checks those sources,
 * so only the tests' own files count here.
 */
export const rootTestDiagnostics = (output: string): string[] =>
  output
    .split(/\n(?=\S)/)
    .filter((block) => /^tests\/[^(]+\(\d+,\d+\): error /.test(block))
    .map((block) => block.trimEnd());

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
      const diagnostics = rootTestDiagnostics(output);
      // A type checker that fails without any diagnostic (a crash, a broken configuration) fails the rule too.
      if (diagnostics.length > 0 || (code !== 0 && !/\(\d+,\d+\): error TS\d+/.test(output)))
        findings.push({
          file: join(workspaceRoot, "tests"),
          message: `root tests typecheck failed (exit ${code})\n${diagnostics.length > 0 ? diagnostics.join("\n") : output}`,
        });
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
