import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { appIds, packageDir } from "../workspace";
import type { Finding, Rule } from "./rule";

const history = [
  /(?:^|\/)CHANGELOG\.md$/,
  /^apps\/cloud\/docs\/docs\/en\/contributing\/lessons\//,
  // These work on a release from before the move.
  /^apps\/cloud\/services\/oauth\/src\/verification\/upgrade\.ts$/,
  /^(?:\.github\/workflows\/release\.yml|scripts\/release-workflows\.test\.ts)$/,
];

// Deployment files that moved to apps/cloud, apps/cloud/deploy and scripts/fixtures. Compose commands for
// compose.prod.yml name no folder, because an operator may run them in a copy of apps/cloud/deploy.
const runnerProfiles = "apps/cloud/services/runner/(?:seccomp|apparmor)[.]";
const composeFiles = "compose -f (?:[.]/)?compose[.](?:dev|test-s3|sync-test|scale-test)[.]yml";
// Tests read a `styles.css` in the top folder by a path of their own. It is gone, and the failing import would not say where to go.
const stylesheet = "[\"'`]([.][.]/)+styles[.]css[\"'`]";
const topFolder = /^(?:Dockerfile.*|compose.*[.]ya?ml|[.]env[.].*example)$/;

export const rule: Rule = {
  name: "old-paths",
  description: "Files and texts use the places under apps/ instead of the ones from before the moves",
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
      for (const [match] of text.matchAll(new RegExp(`${runnerProfiles}|${composeFiles}`, "g"))) {
        const target = match.startsWith("apps") ? "in apps/cloud/deploy" : "in apps/cloud or scripts/fixtures";
        findings.push({ file: join(workspaceRoot, path), line, message: `${match} is now ${target}` });
      }
      for (const [quoted] of text.matchAll(new RegExp(stylesheet, "g")))
        if (!existsSync(join(workspaceRoot, dirname(path), quoted.slice(1, -1))))
          findings.push({
            file: join(workspaceRoot, path),
            line,
            message: `${quoted} leads to no file; Cloud's shared stylesheet is packages/cloud/src/styles/global.css`,
          });
    };
    for (const path of git("ls-files", "-z").split("\0")) {
      report(path, path);
      if (topFolder.test(path))
        findings.push({ file: join(workspaceRoot, path), message: `${path} belongs in apps/cloud, apps/cloud/deploy or scripts/fixtures` });
    }
    for (const hit of git(
      "grep",
      "-InzE",
      `docs[-]site|pwas[/]|${moved}|${runnerProfiles}|${composeFiles}|${stylesheet}`.replaceAll("(?:", "("),
    ).split("\n")) {
      const [path = "", line, text = ""] = hit.split("\0");
      report(path, text, Number(line));
    }
    return findings;
  },
};
