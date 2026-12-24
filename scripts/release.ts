/**
 * Versions, tags and GitHub releases from the entries in `.changeset/`.
 *
 *   bun scripts/release.ts version              write versions, changelogs and bun.lock from the pending entries
 *   bun scripts/release.ts tag --dry-run        show what the next `tag` would create
 *   bun scripts/release.ts tag --since <sha>    create the missing tags and GitHub releases of the last release commit
 *   bun scripts/release.ts tag --version X.Y.Z  resume an existing release
 *
 * main.yml runs both commands. `tag` prints GitHub step outputs. Neither command moves a tag or overwrites a
 * release, so an interrupted run can simply run again.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { productPackage, type ReleaseUnit, releaseUnits, workspaceRoot } from "./workspace";

export type ReleaseEntry = { file: string; releases: Record<string, string>; text: string };

/** Reads one `.changeset/<name>.md`: YAML front matter with `package: bump`, then the changelog text. */
export const parseEntry = (file: string, source: string): ReleaseEntry => {
  const match = /^---\r?\n([\s\S]*?)(?:\r?\n)?---[ \t]*(?:\r?\n([\s\S]*))?$/.exec(source.trimStart());
  if (!match) throw new Error(`${file} must start with a "---" block that names packages, or an empty one`);
  let releases: unknown;
  try {
    releases = Bun.YAML.parse(match[1] ?? "") ?? {};
  } catch (cause) {
    throw new Error(`${file}: write one quoted "package": bump per line between the "---" lines`, { cause });
  }
  if (typeof releases !== "object" || !releases || Array.isArray(releases))
    throw new Error(`${file}: write one quoted "package": bump per line`);
  return {
    file,
    releases: Object.fromEntries(Object.entries(releases).map(([name, bump]) => [name, String(bump)])),
    text: (match[2] ?? "").trim(),
  };
};

export const isEntryFile = (path: string): boolean => /^\.changeset\/(?!README\.md$)[^/]+\.md$/.test(path);

/** The entries that wait for the next release. Entries without a package only explain a pull request. */
export const pendingEntries = (root = workspaceRoot): ReleaseEntry[] => {
  const dir = join(root, ".changeset");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((name) => `.changeset/${name}`)
    .filter(isEntryFile)
    .toSorted()
    .map((file) => parseEntry(file, readFileSync(join(root, file), "utf8")))
    .filter((entry) => Object.keys(entry.releases).length > 0);
};

/** Runs a command to its end and returns its output; `input` is its standard input. */
export const run = (command: string[], cwd: string, input = ""): string => {
  const { exitCode, stdout, stderr } = Bun.spawnSync(command, {
    cwd,
    stdin: Buffer.from(input),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 300_000,
  });
  if (exitCode !== 0) throw new Error(`${command.join(" ")} failed (exit ${exitCode})\n${stdout}${stderr}`.trimEnd());
  return stdout.toString().trimEnd();
};

/** Consumes the pending entries below `root` and writes versions, internal pins and changelogs. */
export const applyVersions = (root = workspaceRoot): void => {
  run([process.execPath, join(workspaceRoot, "node_modules/@changesets/cli/bin.js"), "version"], root);
};

/** The section of one version, without its heading. */
export const changelogSection = (changelog: string, version: string): string => {
  const [, ...sections] = changelog.split(/^## (?=\[?\d+\.\d+\.\d+)/m);
  const section = sections.find((text) => /^\[?([^\s\]]+)/.exec(text)?.[1] === version);
  if (section === undefined) throw new Error(`The changelog has no section for ${version}`);
  return section.slice(section.indexOf("\n") + 1).trim();
};

type Release = { name: string; dir: string; tag: string; version: string };
export type ReleasePlan = { commit: string; releases: Release[] };

/** What `tag` reads from Git. `introduced` is the commit on main that gave a unit its current version. */
export type ReleaseState = {
  units: ReleaseUnit[];
  /** Remote tag → commit. */
  tags: Map<string, string>;
  introduced: (unit: ReleaseUnit) => string;
  /** Whether this push brought the commit to main. */
  pushed: (commit: string) => boolean;
  oldestFirst: (commits: string[]) => string[];
};

/**
 * The release this run has to finish. All versions that one commit introduced are one release. It is due while one
 * of them has no tag, and it stays due for every run of the push that brought it, so a repeated run resumes instead
 * of doing nothing. The release belongs to the commit that introduced the versions: the merge queue can land later
 * commits in the same push, and a run that GitHub dropped from the queue is caught up by the next one.
 */
export const dueRelease = ({ units, tags, introduced, pushed, oldestFirst }: ReleaseState): ReleasePlan | undefined => {
  const byCommit = new Map<string, Release[]>();
  for (const unit of units) {
    const tag = `${unit.tagPrefix}${unit.version}`;
    const commit = introduced(unit);
    // A moved package introduces its version again. Its tag stays at the release it came from.
    if ((tags.get(tag) ?? commit) !== commit) continue;
    byCommit.set(commit, [...(byCommit.get(commit) ?? []), { name: unit.name, dir: unit.dir, tag, version: unit.version }]);
  }
  const due = [...byCommit].filter(([commit, releases]) => pushed(commit) || releases.some(({ tag }) => !tags.has(tag)));
  const [commit, ...later] = oldestFirst(due.map(([commit]) => commit));
  if (later.length > 0) console.error(`::warning::More releases are due at ${later.join(", ")}. Run main.yml again after this one.`);
  return commit === undefined ? undefined : { commit, releases: byCommit.get(commit) ?? [] };
};

/** An existing release: every unit whose tag points at the commit of `cloud-v<version>`. */
export const existingRelease = (version: string, { units, tags }: Pick<ReleaseState, "units" | "tags">): ReleasePlan => {
  const commit = tags.get(`cloud-v${version}`);
  if (commit === undefined) throw new Error(`cloud-v${version} has no tag on the remote; only an existing release can be resumed`);
  return {
    commit,
    releases: units.flatMap(({ name, dir, tagPrefix }) =>
      [...tags]
        .filter(([tag, target]) => target === commit && tag.startsWith(tagPrefix))
        .map(([tag]) => ({ name, dir, tag, version: tag.slice(tagPrefix.length) })),
    ),
  };
};

/** The step outputs of main.yml. Without a due Cloud release, the images get a `-next` version and only their sha tag. */
export const releaseOutputs = (plan: ReleasePlan | undefined, head: string, productVersion: string, pending: boolean) => {
  const sha = plan?.commit ?? head;
  const cloud = plan?.releases.find((release) => release.name === productPackage);
  return {
    sha,
    sha12: sha.slice(0, 12),
    version: cloud?.version ?? `${productVersion}-next.${sha.slice(0, 12)}`,
    tags: JSON.stringify(cloud ? [`v${cloud.version}`] : []),
    released: JSON.stringify(plan?.releases.map((release) => release.name) ?? []),
    pending: String(pending),
  };
};

const remoteTags = (root: string): Map<string, string> => {
  const tags = new Map<string, string>();
  // An annotated tag has a second `<tag>^{}` line with its commit, which follows and replaces the tag object.
  for (const line of run(["git", "ls-remote", "--tags", "origin"], root).split("\n").filter(Boolean)) {
    const [sha = "", ref = ""] = line.split("\t");
    tags.set(ref.replace(/^refs\/tags\//, "").replace(/\^\{\}$/, ""), sha);
  }
  return tags;
};

export const gitState = (root: string, since: string): ReleaseState => {
  const git = (...args: string[]) => run(["git", ...args], root);
  const history = git("rev-list", "--first-parent", "HEAD").split("\n");
  const known = since !== "" && !/^0+$/.test(since);
  const pushed = new Set(known ? git("rev-list", "--first-parent", `${since}..HEAD`).split("\n") : []);
  return {
    units: releaseUnits(root),
    tags: remoteTags(root),
    introduced: ({ dir, version }) => {
      const commit = git("log", "--first-parent", "-n1", "--format=%H", `-S"version": "${version}"`, "--", `${dir}/package.json`);
      if (!commit) throw new Error(`No commit introduces version ${version} in ${dir}/package.json; fetch the full history`);
      return commit;
    },
    pushed: (commit) => pushed.has(commit),
    oldestFirst: (commits) => commits.toSorted((a, b) => history.indexOf(b) - history.indexOf(a)),
  };
};

/** Creates the tag and the GitHub release in one API call. An existing release stays as it is. */
const publishRelease = ({ name, dir, tag, version }: Release, commit: string, root: string) => {
  if (Bun.spawnSync(["gh", "release", "view", tag, "--json", "tagName"], { cwd: root, timeout: 60_000 }).exitCode === 0) {
    console.error(`${tag} already has a GitHub release.`);
    return;
  }
  const section = changelogSection(run(["git", "show", `${commit}:${dir}/CHANGELOG.md`], root), version);
  // GitHub refuses release notes above 125,000 characters.
  const notes = section.length < 120_000 ? section : `The notes are too long for this page. See \`${dir}/CHANGELOG.md\` at this tag.`;
  const title = `${tag.slice(0, tag.lastIndexOf("-v"))}: v${version}`;
  // GitHub shows one release as the latest: the product, never a package.
  const latest = `--latest=${name === productPackage}`;
  run(["gh", "release", "create", tag, "--target", commit, "--title", title, "--notes-file", "-", latest], root, notes);
  console.error(`Created ${tag} at ${commit}.`);
};

const usage = `usage: bun scripts/release.ts version
       bun scripts/release.ts tag [--since <sha> | --version X.Y.Z] [--dry-run]`;

if (import.meta.main) {
  const [command, ...args] = Bun.argv.slice(2);
  const option = (name: string) => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? "") : "");
  if (command === "version") {
    if (pendingEntries().length === 0) {
      console.log("No entry in .changeset names a package; nothing to version.");
    } else {
      applyVersions();
      // bun.lock repeats the workspace versions, and `bun pm pack` resolves internal versions from it.
      run([process.execPath, "install", "--lockfile-only"], workspaceRoot);
      for (const { name, version } of releaseUnits()) console.log(`${name} ${version}`);
    }
  } else if (command === "tag") {
    const state = gitState(workspaceRoot, option("--since"));
    const plan = option("--version") ? existingRelease(option("--version"), state) : dueRelease(state);
    if (!args.includes("--dry-run")) for (const release of plan?.releases ?? []) publishRelease(release, plan!.commit, workspaceRoot);
    const product = state.units.find((unit) => unit.name === productPackage)?.version ?? "";
    const outputs = releaseOutputs(plan, run(["git", "rev-parse", "HEAD"], workspaceRoot), product, pendingEntries().length > 0);
    for (const [key, value] of Object.entries(outputs)) console.log(`${key}=${value}`);
  } else {
    console.log(usage);
    process.exit(command === "--help" ? 0 : 2);
  }
}
