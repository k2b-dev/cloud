import { join } from "node:path";
import type { Finding, Rule } from "./rule";

/** Everything Git may track at the top of the repository, each with the reason why it must be there. A folder ends in `/`. */
export const allowed: Record<string, string> = {
  // project folders, described in CONTRIBUTING.md under "Where things are"
  "apps/": "project folder: Cloud, the standalone web apps and the tools website",
  "packages/": "project folder: the npm libraries",
  "patches/": "project folder: changes to npm packages; `bun patch` writes them here and package.json names them",
  "scripts/": "project folder: development, checks, tests and release",
  "skills/": "project folder: skills for coding agents; `bunx skills add` looks for them here",
  "tests/": "project folder: tests that span several workspaces",
  // GitHub
  ".github/": "GitHub reads workflows, actions and issue forms only here",
  "README.md": "GitHub shows it on the start page of the repository",
  LICENSE: "GitHub recognizes the license from it",
  "THIRD_PARTY_NOTICES.md": "belongs beside LICENSE: licenses of what the repository ships from others",
  "CONTRIBUTING.md": "GitHub links it on every new issue and pull request",
  "CODE_OF_CONDUCT.md": "GitHub links it on the start page of the repository",
  "SECURITY.md": "GitHub shows it as the security policy",
  // Git and coding agents
  ".gitignore": "Git reads it for the whole repository",
  "AGENTS.md": "coding agents read it when they start here",
  "CLAUDE.md": "Claude Code reads it when it starts here; it includes AGENTS.md",
  "factory.json": "the software factory reads it here",
  // Bun, TypeScript, Biome, Docker, Changesets
  "package.json": "Bun reads the workspaces, the shared versions and the commands from it",
  "bun.lock": "Bun keeps it beside the package.json of the workspaces",
  "bunfig.toml": "Bun reads it from the folder it starts in",
  "tsconfig.json": "TypeScript in an editor looks for it above scripts/, which has none of its own",
  "tsconfig.base.json": "the tsconfig.json of every workspace extends it",
  "biome.json": "Biome looks for its configuration here",
  ".dockerignore": "Docker reads it from the build context, which is the whole repository",
  ".changeset/": "Changesets reads the release entries only here",
};

export const rule: Rule = {
  name: "root-entries",
  description: "The top of the repository holds only project folders and files that GitHub or a tool expects there",
  run: async ({ workspaceRoot }) => {
    // What Git tracks, so a local file that nobody commits is no finding.
    const listed = Bun.spawnSync(["git", "ls-files", "-z"], { cwd: workspaceRoot });
    if (listed.exitCode !== 0) throw new Error(`git ls-files failed: ${listed.stderr}`);
    const files = listed.stdout.toString().split("\0").filter(Boolean);
    const entries = new Set(files.map((file) => file.replace(/\/.*/s, "/")));
    const findings: Finding[] = [];
    for (const entry of entries)
      if (!Object.hasOwn(allowed, entry))
        findings.push({
          file: join(workspaceRoot, entry),
          message: `Does not belong at the top of the repository. Put it where its owner is: product code and its styles, images and deployment files into apps/ or packages/, a tool into scripts/, a test and its data into tests/ or beside the code it tests, a page into apps/cloud/docs/. Only if GitHub or a tool looks for it here, add it with that reason to scripts/checks/root-entries.ts.`,
        });
    for (const entry of Object.keys(allowed))
      if (!entries.has(entry))
        findings.push({
          file: join(workspaceRoot, "scripts/checks/root-entries.ts"),
          message: `${entry} is no longer at the top of the repository; remove it from the list.`,
        });
    return findings;
  },
};
