import { join } from "node:path";
import type { Finding, Rule } from "./rule";

/** The branches of a filter pattern with its groups written out: `^(a|b/(c|d))` becomes `^a`, `^b/c` and `^b/d`. */
export const branches = (pattern: string): string[] => {
  let depth = 0;
  let open = -1;
  let group: [number, number] | undefined;
  const cuts: number[] = [];
  for (let index = 0; index < pattern.length; index++) {
    const char = pattern[index];
    if (char === "\\") index++;
    else if (char === "[") index = pattern.indexOf("]", index + 2);
    else if (char === "(" && depth++ === 0) open = index;
    else if (char === ")" && --depth === 0) group ??= [open, index];
    else if (char === "|" && depth === 0) cuts.push(index);
  }
  if (cuts.length > 0) return [-1, ...cuts].flatMap((cut, index) => branches(pattern.slice(cut + 1, cuts[index])));
  if (!group) return [pattern];
  const [start, end] = group;
  return branches(pattern.slice(start + 1, end)).flatMap((branch) => branches(pattern.slice(0, start) + branch + pattern.slice(end + 1)));
};

type Workflow = { on?: Record<string, { paths?: string[] } | null> | string | string[] };

/**
 * A path filter whose file moved away matches nothing: its job is skipped, and the gate stays green. Every branch of
 * the filters in ci.yml and every `paths:` entry of a workflow must therefore match a file that exists.
 */
export const rule: Rule = {
  name: "path-filters",
  description: "every CI path filter matches a file that exists",
  run: async ({ workspaceRoot }) => {
    const listed = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: workspaceRoot });
    if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
    const files = listed.stdout.toString().split("\0").filter(Boolean);
    const findings: Finding[] = [];
    const report = (path: string, source: string, entry: string) =>
      findings.push({
        file: join(workspaceRoot, path),
        line: source.slice(0, source.indexOf(entry)).split("\n").length,
        message: `the path filter ${entry} matches no file; a change would skip the jobs behind it`,
      });
    for (const path of files.filter((file) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(file))) {
      const source = await Bun.file(join(workspaceRoot, path)).text();
      const { on } = Bun.YAML.parse(source) as Workflow;
      for (const event of Object.values(typeof on === "object" && !Array.isArray(on) ? on : {}))
        for (const entry of event?.paths ?? []) {
          const glob = new Bun.Glob(entry.replace(/^!/, ""));
          if (!files.some((file) => glob.match(file))) report(path, source, entry);
        }
      // `shared='…'`, `match '…'` and `match "$shared|…$app…"`
      for (const [, , filter] of source.matchAll(/(?:\bshared=|\bmatch )(["'])(\^.+?|\$shared\|.+?)\1/g))
        for (const branch of branches(filter!.replace("$shared|", ""))) {
          const pattern = new RegExp(branch.replaceAll("$app", "[^/]+"));
          if (!files.some((file) => pattern.test(file))) report(path, source, branch);
        }
    }
    return findings;
  },
};
