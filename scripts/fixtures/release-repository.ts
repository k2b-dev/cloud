import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { run } from "../release";
import { type ReleaseUnit, releaseUnits, workspaceManifests, workspaceRoot } from "../workspace";

/**
 * A Git repository with the real manifests and Changesets configuration of this checkout, but no entries.
 * Nothing in it reaches the network.
 */
export const releaseRepository = () => {
  const root = mkdtempSync(join(tmpdir(), "cloud-release-test-"));
  const manifests = workspaceManifests().map((dir) => `${dir}/package.json`);
  for (const file of ["package.json", "bun.lock", "bunfig.toml", "patches", ".changeset/config.json", ...manifests])
    cpSync(join(workspaceRoot, file), join(root, file), { recursive: true });

  const git = (...args: string[]) =>
    run(["git", "-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", ...args], root);
  /** Writes these files and commits everything; returns the commit. */
  const commit = (message: string, files: Record<string, string> = {}): string => {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), content);
    }
    git("add", "--all");
    git("commit", "--quiet", "--allow-empty", "--message", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet", "--initial-branch=main");
  commit("base");
  return {
    root,
    git,
    commit,
    versions: () => Object.fromEntries(releaseUnits(root).map(({ name, version }: ReleaseUnit) => [name, version])),
    remove: () => rmSync(root, { recursive: true, force: true }),
  };
};

/** The text of a `.changeset/<name>.md`. */
export const entry = (releases: Record<string, string>, text = "Something changed."): string =>
  `---\n${Object.entries(releases)
    .map(([name, bump]) => `"${name}": ${bump}\n`)
    .join("")}---\n\n${text}\n`;

export const bumped = (version = "", bump: "patch" | "minor"): string => {
  const [major, minor, patch] = version.split(".").map(Number);
  return bump === "minor" ? `${major}.${Number(minor) + 1}.0` : `${major}.${minor}.${Number(patch) + 1}`;
};
