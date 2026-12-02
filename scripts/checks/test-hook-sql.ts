import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { workspacePackages } from "../workspace";
import { listFiles, sourceFilePattern } from "./files";
import type { Finding, Rule } from "./rule";

const platformSqlImport = /import\s*\{[^}]*\bsql\b[^}]*\}\s*from\s*"@k2b\/cloud"/;
const topLevelHook = /^(?:afterAll|afterEach|beforeAll|beforeEach)\(/;
const sqlUse = /\bsql(?:\.\w|`)/;
// A condition, an early return, optional chaining, or a loop over what the gated setup created.
const guard = /\bif\s*\(|\breturn\b|\?\.|\bfor\s*\(/;

/** Parentheses opened minus closed outside comments and one-line strings: enough to find where a hook call ends. */
const depthChange = (line: string): number => {
  const code = line.replace(/\/\/.*$/, "").replace(/(["'`])(?:\\.|(?!\1).)*\1/g, "");
  return (code.match(/\(/g)?.length ?? 0) - (code.match(/\)/g)?.length ?? 0);
};

export type HookFinding = { file: string; line: number };

/**
 * Lines of top-level lifecycle hooks that touch the platform `sql` before any guard in the hook. bun:test runs a
 * top-level hook even when every test of the file skips, so without CLOUD_TEST_* such a hook throws "sql used before
 * platform start" and the run shows a failure that names no test.
 */
export const findUnguardedHookSql = (source: string): number[] => {
  if (!platformSqlImport.test(source)) return [];
  const lines = source.split("\n");
  const found: number[] = [];
  for (let start = 0; start < lines.length; start += 1) {
    if (!topLevelHook.test(lines[start]!)) continue;
    let guarded = false;
    let depth = 0;
    for (let index = start; index < lines.length; index += 1) {
      const line = lines[index]!;
      // A guard on the same line counts when it comes first: `if (database) await sql.close();`.
      const use = line.search(sqlUse);
      const check = line.search(guard);
      if (use >= 0 && !guarded && (check < 0 || check > use)) {
        found.push(index + 1);
        break;
      }
      if (check >= 0) guarded = true;
      depth += depthChange(line);
      if (depth <= 0) break;
    }
  }
  return found;
};

export const collectHookSqlFindings = (workspaceRoot: string): HookFinding[] => {
  const findings: HookFinding[] = [];
  for (const dir of [...workspacePackages(workspaceRoot), "scripts", "tests"]) {
    for (const file of listFiles(join(workspaceRoot, dir), sourceFilePattern)) {
      if (!/\.test\.tsx?$/.test(file) || file.includes("/node_modules/")) continue;
      for (const line of findUnguardedHookSql(readFileSync(file, "utf8"))) findings.push({ file: relative(workspaceRoot, file), line });
    }
  }
  return findings.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line));
};

/**
 * A test file's top-level hook reaches the platform `sql` only behind a guard: the database the file gated through
 * scripts/fixtures/test-infra.ts (`if (!database) return;`), or a hook inside a gated suite. A plain `bun run test`
 * without CLOUD_TEST_* then skips the file's integration tests cleanly instead of failing in a hook.
 */
export const rule: Rule = {
  name: "test-hook-sql",
  description: "Top-level test hooks touch the platform sql only behind the database gate, so runs without CLOUD_TEST_* skip cleanly",
  run: async ({ workspaceRoot }) =>
    collectHookSqlFindings(workspaceRoot).map(
      ({ file, line }): Finding => ({
        file: join(workspaceRoot, file),
        line,
        message:
          "a top-level hook uses the platform sql without a guard; without CLOUD_TEST_* it throws 'sql used before platform start'. Guard it on the gated database (`if (!database) return;`) or move it into a gated suite (scripts/fixtures/test-infra.ts).",
      }),
    ),
};
