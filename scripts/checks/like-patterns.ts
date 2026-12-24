/**
 * A `LIKE` or `ILIKE` pattern built around a value, `` `%${value}%` ``, escapes that value with `escapeLikePattern`
 * from `@k2b/cloud/services`. Unescaped, a search for `50%`, `a_b` or `\` reads `%`, `_` and `\` as wildcards and
 * matches rows that do not contain the text (#1907). A value that cannot hold them, such as an ID, stays as it is
 * with a line in the baseline.
 *
 * Known patterns stay in the baseline, one line per pattern as `"<file>: <pattern>"` (a JSON string) with an optional
 * reason after ` # `; the counts only go down.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding, Rule } from "./rule";

const BASELINE = "scripts/checks/like-patterns.baseline";
/** A template literal `%${...}%`: a pattern that matches its value anywhere in a text (a percent-encoding has no closing `%`). */
const PATTERN = /`%\$\{([^`]*?)\}%`/g;
/** Escapes that make a value safe inside a pattern: the shared helper, or the same three replacements written out. */
const ESCAPED = [
  /^escapeLikePattern\(/,
  /^escapeSearchLikePattern\(/,
  /^(?:[\w.]+\.)?escapeLike\(/,
  /\.replace\(\/\(?\[\\\\%_\]\)?\/g/,
  /\.replace\(\/%\/g, "\\\\%"\)/,
];

export type Entry = { key: string; reason: string };
const LINE = /^("(?:[^"\\]|\\.)*")(?:\s+#\s+(.*))?$/;
export const readBaseline = (path: string): Entry[] =>
  existsSync(path)
    ? readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, index) => {
          if (!line.trim() || line.startsWith("#")) return [];
          const match = line.trim().match(LINE);
          if (!match) throw new Error(`${BASELINE}:${index + 1} is no JSON string with an optional " # reason": ${line}`);
          return [{ key: JSON.parse(match[1]!) as string, reason: match[2]?.trim() ?? "" }];
        })
    : [];

const HEADER = [
  "# Known `%${value}%` patterns whose value is not escaped with escapeLikePattern: one line per pattern as",
  '# "<file>: <pattern>" (a JSON string), an optional reason after ` # `. Counts only go down;',
  "# `bun scripts/check.ts like-patterns --fix` removes lines whose pattern is gone.",
];
export const formatBaseline = (entries: readonly Entry[]): string =>
  `${[...HEADER, ...entries.map(({ key, reason }) => `${JSON.stringify(key)}${reason ? ` # ${reason}` : ""}`).sort()].join("\n")}\n`;

/** The unescaped patterns of one source text, with their lines. */
export const unescapedPatterns = (text: string): { pattern: string; line: number }[] =>
  [...text.matchAll(PATTERN)].flatMap((match) => {
    const value = match[1]!.trim();
    if (ESCAPED.some((escape) => escape.test(value))) return [];
    return [{ pattern: match[0], line: text.slice(0, match.index).split("\n").length }];
  });

const sourceFiles = async (workspaceRoot: string) => {
  // In a Git path pattern `*` also crosses folders, so `apps/*/src` reaches `apps/cloud/services/mail/src`.
  const patterns = ["packages", "apps"].flatMap((dir) => [`${dir}/*/src/**/*.ts`, `${dir}/*/src/**/*.tsx`]);
  const listed = Bun.spawnSync(["git", "ls-files", "--", ...patterns], { cwd: workspaceRoot });
  return listed.stdout
    .toString()
    .split("\n")
    .filter((file) => file && !/\.(test|spec)\.tsx?$/.test(file) && existsSync(join(workspaceRoot, file)));
};

export const rule: Rule = {
  name: "like-patterns",
  description: "A LIKE pattern built around a value (`%${value}%`) escapes it with escapeLikePattern",
  run: async ({ workspaceRoot, fix }) => {
    const baselinePath = join(workspaceRoot, BASELINE);
    let remaining: Entry[];
    try {
      remaining = readBaseline(baselinePath);
    } catch (error) {
      return [{ file: baselinePath, message: error instanceof Error ? error.message : String(error) }];
    }
    const kept: Entry[] = [];
    const failures: Finding[] = [];
    for (const file of await sourceFiles(workspaceRoot)) {
      const text = readFileSync(join(workspaceRoot, file), "utf8");
      if (!text.includes("`%${")) continue;
      for (const found of unescapedPatterns(text)) {
        const key = `${file}: ${found.pattern}`;
        const at = remaining.findIndex((entry) => entry.key === key);
        if (at >= 0) kept.push(...remaining.splice(at, 1));
        else
          failures.push({
            file: join(workspaceRoot, file),
            line: found.line,
            message: `${found.pattern} reads %, _ and \\ in its value as wildcards: escape the value with escapeLikePattern from @k2b/cloud/services, or add "${key}" with its reason to ${BASELINE}.`,
          });
      }
    }
    if (remaining.length > 0 && fix) writeFileSync(baselinePath, formatBaseline(kept));
    else
      for (const entry of remaining)
        failures.push({
          file: baselinePath,
          message: `Fixed: remove “${entry.key}” from the baseline (bun scripts/check.ts like-patterns --fix).`,
        });
    return failures;
  },
};
