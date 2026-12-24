import { join } from "node:path";
import { appIds, packageDir } from "../workspace";
import type { Finding, Rule } from "./rule";

const history = [
  /(?:^|\/)CHANGELOG\.md$/,
  /^apps\/cloud\/docs\/docs\/en\/contributing\/lessons\//,
  // These work on a release from before the move.
  /^apps\/cloud\/services\/oauth\/src\/verification\/upgrade\.ts$/,
  /^(?:\.github\/workflows\/release\.yml|scripts\/release-workflows\.test\.ts)$/,
];

export const rule: Rule = {
  name: "old-paths",
  description: "Files and texts use the folders under apps/ instead of the ones from before the move",
  run: async ({ workspaceRoot }) => {
    const moved = `packages/(${[...appIds(workspaceRoot), "cloud-cli", "speedtest"].sort((a, b) => b.length - a.length).join("|")})`;
    const old = new RegExp(`(?<![\\w@-])docs[-]site(?![\\w-])|(?<![\\w@/-])pwas[/]|${moved}(?![\\w-])`, "g");
    const git = (...args: string[]) => {
      const { exitCode, stdout, stderr } = Bun.spawnSync(["git", ...args], { cwd: workspaceRoot });
      // git grep exits with 1 when no line matches
      if (exitCode > 1) throw new Error(`git ${args[0]} failed: ${stderr}`);
      return stdout.toString();
    };
    const findings: Finding[] = [];
    const report = (path: string, text: string, line?: number) => {
      if (history.some((pattern) => pattern.test(path))) return;
      for (const [match, id] of text.matchAll(old)) {
        const target = id ? packageDir(id) : match.startsWith("docs") ? "apps/cloud/docs" : "apps/cloud/pwas or apps/notes";
        findings.push({ file: join(workspaceRoot, path), line, message: `${match} is now ${target}` });
      }
    };
    for (const path of git("ls-files", "-z").split("\0")) report(path, path);
    for (const hit of git("grep", "-InzE", `docs[-]site|pwas[/]|${moved}`).split("\n")) {
      const [path = "", line, text = ""] = hit.split("\0");
      report(path, text, Number(line));
    }
    return findings;
  },
};
