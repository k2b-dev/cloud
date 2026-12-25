/**
 * Checks that a pull request describes what it ships in `.changeset/`, and that a release pull request is
 * exactly what `scripts/release.ts version` writes.
 *
 *   bun scripts/check-changeset.ts                      committed changes since origin/main
 *   bun scripts/check-changeset.ts --base HEAD^1 --event pull_request --author <login>
 *
 * Who must be named follows from the path of each changed file:
 * - tests, repository scripts, CI, and contributor documentation ship nothing and need no entry;
 * - a published package needs an entry that names it;
 * - an application, PWA, website or the CLI ships with Cloud and needs an entry that names @k2b/cloud-product;
 * - anything else, such as documentation, a Dockerfile, Compose or the lockfile, needs any entry; one without a
 *   package says in its text why nothing is released.
 * Deleting an entry never counts as one. Taking an unreleased change back deletes its entry and adds one without a
 * package that says so.
 *
 * Dependabot cannot write an entry, so its updates only get the finding as a note. If one changes a published
 * package, add the entry in a pull request of its own: the packed consumer check refuses the release without it.
 */
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyVersions, isEntryFile, parseEntry, pendingEntries, type ReleaseEntry, run, writeRelease } from "./release";
import { productPackage, type ReleaseUnit, releaseUnits, unreleasedWorkspaces, workspacePackages, workspaceRoot } from "./workspace";

/** Tests, tooling and contributor text. A change here alters nothing that Cloud ships. */
const notShipped = [
  /^(?:\.changeset|\.github|fixtures|scripts|skills\/verify-cloud|tests)\//,
  /^apps\/cloud\/docs\/(?:docs\/en\/contributing|evals)\//,
  /^(?:biome\.json|factory\.json|\.gitignore|apps\/cloud\/(?:Dockerfile|compose)\.dev(?:\.yml)?|[^/]+\.md)$/,
  /(?:^|\/)(?:AGENTS|CHANGELOG|CLAUDE)\.md$/,
  /(?:^|\/)(?:test|tests|bench|evals|fixture|fixtures|__snapshots__)\//,
  /\.(?:test|spec|bench|(?:[\w-]+-)?(?:fixture|harness|suite))\.[jt]sx?$/,
  /\/scripts\/test(?:-[\w-]+)?\.ts$/,
];

/** Build files of an application. They seldom change what it does, so an entry with a reason is enough. */
const buildFile = /(?:^|\/)(?:package\.json|tsconfig[\w.]*\.json|(?:[\w-]+\.)?Dockerfile)$/;

/** A Dependabot pull request that changes nothing but dependency files. */
export const isDependencyUpdate = (author: string, changed: string[]): boolean =>
  author === "dependabot[bot]" &&
  changed.every((file) => /^\.github\/|(?:^|\/)(?:package\.json|bun\.lock|(?:[\w-]+\.)?Dockerfile)$/.test(file));

export type Requirement = { file: string; owner: string } | { file: string; owner?: undefined };

/** The package an entry must name for a changed file, no owner when any entry will do, or nothing. */
export const requirement = (file: string, units: ReleaseUnit[], workspaces: string[]): Requirement | undefined => {
  if (notShipped.some((pattern) => pattern.test(file))) return undefined;
  if (unreleasedWorkspaces.some((dir) => file.startsWith(`${dir}/`))) return undefined;
  const unit = units.find(({ dir, name }) => name !== productPackage && file.startsWith(`${dir}/`));
  if (unit) return { file, owner: unit.name };
  // The documentation site is a workspace too, but a text correction may wait for the next release.
  const application = workspaces.some((dir) => dir !== "apps/cloud/docs" && file.startsWith(`${dir}/`)) && !buildFile.test(file);
  return application || file.startsWith("skills/cloud-cli/") ? { file, owner: productPackage } : { file };
};

const example = (name: string) =>
  `Add .changeset/<any-name>.md:\n\n---\n"${name}": patch\n---\n\nOne sentence that says what changes for the person who uses it.`;

/** Files that Changesets and this check would read differently, such as `.changeset/pre/a.md` or `.changeset/.a.md`. */
export const strayFiles = (files: string[]): string[] =>
  files
    .filter((file) => file.startsWith(".changeset/") && !isEntryFile(file))
    .filter((file) => file !== ".changeset/README.md" && file !== ".changeset/config.json")
    .map((file) => `${file} is no release entry. Put an entry directly into .changeset/, with a lowercase name such as mail-lists.md.`);

/** What is wrong with one added or edited entry. */
export const entryFindings = ({ file, releases, text }: ReleaseEntry, units: ReleaseUnit[]): string[] => {
  const named = Object.entries(releases);
  if (!text) return [`${file} has no text. ${named.length ? "Say what changes" : "Say why nothing is released"} below the second "---".`];
  return named.flatMap(([name, bump]) => {
    const unit = units.find((candidate) => candidate.name === name);
    if (!unit)
      return [`${file} names ${name}, which has no version of its own. Name ${productPackage} for everything that ships with Cloud.`];
    if (!["patch", "minor", "major"].includes(bump)) return [`${file}: "${bump}" is no bump for ${name}; write patch or minor.`];
    const breaking = text.startsWith("**Breaking:**");
    if (unit.version.startsWith("0.") && bump === "major")
      return [
        `${file}: major would release ${name} 1.0.0. Below 1.0, write minor and start the text with "**Breaking:**"; the maintainer must approve it.`,
      ];
    if (breaking && bump === "patch") return [`${file}: a breaking change needs minor for ${name}, not patch.`];
    return [];
  });
};

export type PullRequest = {
  changed: string[];
  units: ReleaseUnit[];
  workspaces: string[];
  /** Entries the pull request adds or edits. */
  entries: ReleaseEntry[];
  /** Entries it deletes. */
  removed: ReleaseEntry[];
};

export const pullRequestFindings = ({ changed, units, workspaces, entries, removed }: PullRequest): string[] => {
  const findings = entries.flatMap((entry) => entryFindings(entry, units));
  const required = changed.flatMap((file) => requirement(file, units, workspaces) ?? []);
  // Taking an unreleased change back names nothing, because nothing is released. It has to say so in an entry.
  const explained = entries.some(({ releases, text }) => Object.keys(releases).length === 0 && text !== "");
  const named = new Set((explained ? [...entries, ...removed] : entries).flatMap(({ releases }) => Object.keys(releases)));
  const owners = Map.groupBy(
    required.filter((item) => item.owner !== undefined && !named.has(item.owner)),
    (item) => item.owner ?? "",
  );
  for (const [owner, [first, ...more]] of owners) {
    const files = `${first?.file}${more.length ? ` and ${more.length} more` : ""}`;
    const undone = removed.find(({ releases }) => releases[owner]);
    const revert = `\n\nThis pull request deletes ${undone?.file}. If it takes that change back, add an entry without a package that says so.`;
    findings.push(`${files} changed, but no entry of this pull request names ${owner}. ${example(owner)}${undone ? revert : ""}`);
  }
  if (owners.size === 0 && entries.length === 0 && required[0])
    findings.push(
      `${required[0].file} can change what Cloud ships. ${example(productPackage)}\n\nIf nothing is released, leave out the package line and say why.`,
    );
  return findings;
};

export type ReleasePullRequest = {
  changed: string[];
  /** The tree of the pull request, and the tree that the entries on the base branch give. */
  actual: string;
  expected: string;
};

/** Changesets adds the commit of an entry when it can find it, which depends on the clone and not on the release. */
const withoutCommits = (changelog: string): string =>
  changelog.replace(/^- [0-9a-f]{7}: /gm, "- ").replace(/^(- Updated dependencies) \[[0-9a-f]{7}\]$/gm, "$1");

/** A release pull request is exactly what the release script writes from the entries of its base. */
export const releaseFindings = ({ changed, actual, expected }: ReleasePullRequest): string[] => {
  const units = releaseUnits(actual);
  const planned = releaseUnits(expected);
  const stale = "The release pull request is out of date; wait until Main has refreshed it.";
  const wrongVersions = units.filter(({ name, version }) => planned.find((unit) => unit.name === name)?.version !== version);
  const written = ["bun.lock", ...units.flatMap(({ dir }) => [`${dir}/package.json`, `${dir}/CHANGELOG.md`])];
  const read = (root: string, file: string) => (existsSync(join(root, file)) ? withoutCommits(readFileSync(join(root, file), "utf8")) : "");
  return [
    ...wrongVersions.map(({ name, version }) => {
      const right = planned.find((unit) => unit.name === name)?.version;
      return `${name} is ${version}, but the entries on the base branch give ${right}. ${stale}`;
    }),
    ...pendingEntries(actual).map(({ file }) => `${file} is not part of this release. ${stale}`),
    // Wrong versions repeat in pins, changelogs and the lockfile, so these files say more once the versions are right.
    ...written
      .filter((file) => wrongVersions.length === 0 && read(actual, file) !== read(expected, file))
      .map((file) => `${file} is not what the entries on the base branch give. ${stale}`),
    ...changed
      .filter((file) => !written.includes(file) && !isEntryFile(file))
      .map((file) => `${file} does not belong into a release. Versions change only through scripts/release.ts.`),
  ];
};

/** Extracts what a release reads and writes: manifests, lockfile, dependency patches, entries and changelogs. */
const treeAt = async (commit: string, root: string): Promise<string> => {
  const dir = await mkdtemp(join(tmpdir(), "cloud-release-"));
  const paths = run(["git", "ls-tree", "-r", "--name-only", commit], root)
    .split("\n")
    .filter((path) =>
      /^(?:bun\.lock|bunfig\.toml|(?:\.changeset|patches)\/.+|(?:.+\/)?package\.json|(?:apps|packages)\/.+\/CHANGELOG\.md)$/.test(path),
    );
  const archive = Bun.spawnSync(["git", "archive", "--format=tar", commit, "--", ...paths], { cwd: root, timeout: 60_000 });
  if (archive.exitCode !== 0) throw new Error(`git archive ${commit} failed: ${archive.stderr}`);
  const extract = Bun.spawnSync(["tar", "-x", "-C", dir], { stdin: archive.stdout, timeout: 60_000 });
  if (extract.exitCode !== 0) throw new Error(`Extracting ${commit} failed: ${extract.stderr}`);
  return dir;
};

/** The versions after the next release of the tree in `dir`, computed by Changesets itself. Changes the tree. */
const nextVersions = (dir: string): ReleaseUnit[] => {
  if (pendingEntries(dir).length > 0) applyVersions(dir);
  return releaseUnits(dir);
};

/** The units of `after` whose version differs. A unit that `before` lacks is new, not released. */
const newVersions = (before: ReleaseUnit[], after: ReleaseUnit[]): ReleaseUnit[] =>
  after.filter(({ name, version }) => before.some((unit) => unit.name === name && unit.version !== version));

export const checkChangesets = async ({ root = workspaceRoot, base = "origin/main", event = "pull_request", author = "" } = {}) => {
  const git = (...args: string[]) => run(["git", ...args], root);
  const from = git("merge-base", base, "HEAD");
  const changed = git("diff", "--name-only", "--no-renames", from, "HEAD").split("\n").filter(Boolean);
  const [before, after] = await Promise.all([treeAt(from, root), treeAt("HEAD", root)]);
  try {
    const old = releaseUnits(before);
    const units = releaseUnits(after);
    const release = newVersions(old, units);
    if (release.length > 0) {
      if (pendingEntries(before).length > 0) writeRelease(before);
      return { release: true, findings: releaseFindings({ changed, actual: after, expected: before }), notes: [], next: release };
    }
    const findings = strayFiles(git("ls-tree", "-r", "--name-only", "HEAD", "--", ".changeset/").split("\n"));
    const notes: string[] = [];
    // The merge queue tests a merge that already passed this part as a pull request.
    if (event === "pull_request") {
      const entries = (commit: string, filter: string) =>
        git("diff", "--name-only", "--no-renames", `--diff-filter=${filter}`, from, "HEAD", "--", ".changeset")
          .split("\n")
          .filter(isEntryFile)
          .flatMap((file) => {
            try {
              return parseEntry(file, git("show", `${commit}:${file}`));
            } catch (error) {
              findings.push(error instanceof Error ? error.message : String(error));
              return [];
            }
          });
      const change = { changed, units, workspaces: workspacePackages(after), entries: entries("HEAD", "d"), removed: entries(from, "D") };
      (isDependencyUpdate(author, changed) ? notes : findings).push(...pullRequestFindings(change));
    }
    // Changesets must be able to read what lands on main, or the next release pull request cannot be written.
    const next = findings.length > 0 ? [] : newVersions(units, nextVersions(after));
    return { release: false, findings, notes, next };
  } finally {
    await Promise.all([before, after].map((dir) => rm(dir, { recursive: true, force: true })));
  }
};

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  const option = (name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  if (args.includes("--help")) {
    console.log("usage: bun scripts/check-changeset.ts [--base <commit>] [--event <github.event_name>] [--author <login>]");
    process.exit(0);
  }
  const { release, findings, notes, next } = await checkChangesets({
    base: option("--base"),
    event: option("--event"),
    author: option("--author"),
  });
  for (const finding of findings) console.error(`${finding}\n`);
  if (findings.length > 0) {
    console.error("See apps/cloud/docs/docs/en/contributing/release-process.md#describe-the-change.");
    process.exit(1);
  }
  for (const note of notes) console.log(`Not required from Dependabot: ${note}\n`);
  const versions = next.map(({ name, version }) => `${name} ${version}`).join(", ") || "nothing";
  console.log(release ? `Release pull request: ${versions}.` : `Release entries pass. The next release contains ${versions}.`);
}
