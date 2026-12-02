import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isDirectory, isTestFile, listFiles } from "./files";
import type { Finding, Rule } from "./rule";

/**
 * Postgres takes the table lock of `ADD COLUMN IF NOT EXISTS` (ACCESS EXCLUSIVE) and `CREATE INDEX IF NOT EXISTS`
 * (SHARE) before it checks whether the object exists, and so it does for `DROP COLUMN/CONSTRAINT IF EXISTS` and for a
 * column's `SET/DROP NOT NULL` or `TYPE` that changes nothing. At startup such a statement waits behind a dump, an index
 * build or a long transaction, and every query of the table queues behind it. Migrations use `addColumns` and
 * `createIndexes` from `packages/cloud/src/services/migration-ddl.ts`, which read the catalog first and bound the wait,
 * and run other changes in `withTableLock` behind a catalog check.
 */
const HELPER = "packages/cloud/src/services/migration-ddl.ts";
export const BASELINE = "scripts/checks/startup-ddl-locks.baseline";
/** Migration sources: TypeScript and the plain SQL scripts that migrations run. */
export const FILES = /\.(?:ts|tsx|sql)$/;
const STATEMENT =
  /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS|CREATE\s+(?:UNIQUE\s+)?INDEX\s+IF\s+NOT\s+EXISTS|DROP\s+(?:COLUMN|CONSTRAINT)\s+IF\s+EXISTS/gi;
/**
 * A column change has no IF NOT EXISTS form to tell it apart, so it counts wherever an SQL template starts with ALTER
 * TABLE, also behind a condition in code. In a DO block that checks the catalog first, or in a statement built as a plain
 * string, it does not count.
 */
const UNGATED_ALTER = /(?:\b(?:sql|tx|db)|\.unsafe\()\s*`(\s*ALTER\s+TABLE\b[^`]*)`/gi;
const COLUMN_CHANGE = /ALTER\s+COLUMN\s+\w+\s+(?:(?:SET|DROP)\s+NOT\s+NULL|(?:SET\s+DATA\s+)?TYPE\b)/gi;
const header = [
  "# Startup DDL that locks a table even when nothing changes, per file: <count> <file>.",
  "# A file may only lose statements: move them to addColumns/createIndexes (@k2b/cloud/services/migration-ddl).",
  "# `bun scripts/check.ts startup-ddl-locks --fix` lowers or removes entries; it never raises one.",
];

/** Lines of every unconditional locking DDL statement in one source. */
export const lockingStatements = (source: string): number[] => {
  const lineAt = (index: number) => source.slice(0, index).split("\n").length;
  const lines = [...source.matchAll(STATEMENT)].map((match) => lineAt(match.index));
  for (const template of source.matchAll(UNGATED_ALTER)) {
    const start = template.index + template[0].indexOf(template[1]!);
    for (const change of template[1]!.matchAll(COLUMN_CHANGE)) lines.push(lineAt(start + change.index));
  }
  return lines.sort((a, b) => a - b);
};

const readBaseline = (path: string): Map<string, number> => {
  const baseline = new Map<string, number>();
  if (!existsSync(path)) return baseline;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim() || line.startsWith("#")) continue;
    const match = /^(\d+) (\S+)$/.exec(line);
    if (!match) throw new Error(`Invalid startup-ddl-locks baseline entry: ${line}`);
    baseline.set(match[2]!, Number(match[1]));
  }
  return baseline;
};

const writeBaseline = (path: string, baseline: ReadonlyMap<string, number>) =>
  writeFileSync(
    path,
    `${[
      ...header,
      ...[...baseline]
        .filter(([, count]) => count > 0)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([file, count]) => `${count} ${file}`),
    ].join("\n")}\n`,
  );

export const rule: Rule = {
  name: "startup-ddl-locks",
  description: "Startup migrations change tables through the catalog-first helpers, not DDL that locks on every start",
  run: async ({ workspaceRoot, fix }) => {
    const packages = join(workspaceRoot, "packages");
    if (!isDirectory(packages)) return [];
    const baselinePath = join(workspaceRoot, BASELINE);
    const baseline = readBaseline(baselinePath);
    const counts = new Map<string, number[]>();
    for (const entry of readdirSync(packages, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      for (const path of listFiles(join(packages, entry.name, "src"), FILES)) {
        const file = relative(workspaceRoot, path);
        if (isTestFile(path) || file === HELPER) continue;
        const lines = lockingStatements(readFileSync(path, "utf8"));
        if (lines.length > 0) counts.set(file, lines);
      }
    }
    const findings: Finding[] = [];
    const lowered = new Map(baseline);
    for (const [file, lines] of counts) {
      const allowed = baseline.get(file) ?? 0;
      if (lines.length > allowed) {
        findings.push({
          file,
          line: lines[allowed],
          message: `${lines.length} statements that lock the table on every start, ${allowed} allowed; use addColumns, createIndexes or a catalog check with withTableLock from @k2b/cloud/services/migration-ddl`,
        });
      }
    }
    for (const [file, allowed] of baseline) {
      const count = counts.get(file)?.length ?? 0;
      if (count >= allowed) continue;
      lowered.set(file, count);
      if (!fix) findings.push({ file, message: `has ${count} of ${allowed} allowed statements; lower its entry in ${BASELINE} (--fix)` });
    }
    if (fix && [...lowered].some(([file, count]) => baseline.get(file) !== count)) writeBaseline(baselinePath, lowered);
    return findings;
  },
};
