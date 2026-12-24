/**
 * Versions, tags and GitHub releases from the entries in `.changeset/`.
 *
 *   bun scripts/release.ts version                 write versions, changelogs and bun.lock from the pending entries
 *   bun scripts/release.ts tag                     tag the release that this commit is, and say what to build
 *   bun scripts/release.ts resume                  start main.yml for the unfinished release of an earlier commit
 *   bun scripts/release.ts resume --version X.Y.Z  start main.yml again for this release
 *
 * `--dry-run` shows what `tag` and `resume` would do. main.yml runs all commands and reads the output of `tag`.
 *
 * npm and GitHub record the commit of the workflow run as the source of what it publishes. A run therefore only
 * publishes the release of its own commit. Any other release gets a run of its own, on its tag. No command moves a
 * tag or overwrites a release, so an interrupted run can simply run again.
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

/** Changesets skips hidden files and names such as AGENTS.md without a word, so an entry has a lowercase name. */
export const isEntryFile = (path: string): boolean => /^\.changeset\/(?!readme\.md$)[a-z0-9][^/]*\.md$/.test(path);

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

/** Everything a release pull request changes: versions, pins, changelogs, and bun.lock, which repeats the versions. */
export const writeRelease = (root = workspaceRoot): void => {
  applyVersions(root);
  // `bun pm pack` resolves internal versions from the lockfile. Nothing external changes, so this needs no network.
  run([process.execPath, "install", "--lockfile-only"], root);
};

/** The section of one version, without its heading. */
export const changelogSection = (changelog: string, version: string): string => {
  const [, ...sections] = changelog.split(/^## (?=\[?\d+\.\d+\.\d+)/m);
  const section = sections.find((text) => /^\[?([^\s\]]+)/.exec(text)?.[1] === version);
  if (section === undefined) throw new Error(`The changelog has no section for ${version}`);
  return section.slice(section.indexOf("\n") + 1).trim();
};

export type Release = { name: string; dir: string; tag: string; version: string };

const productTag = (version: string) => `cloud-v${version}`;

const remoteTags = (root: string): Map<string, string> => {
  const tags = new Map<string, string>();
  // An annotated tag has a second `<tag>^{}` line with its commit, which follows and replaces the tag object.
  for (const line of run(["git", "ls-remote", "--tags", "origin"], root).split("\n").filter(Boolean)) {
    const [sha = "", ref = ""] = line.split("\t");
    tags.set(ref.replace(/^refs\/tags\//, "").replace(/\^\{\}$/, ""), sha);
  }
  return tags;
};

/** What Git knows about the releases of this checkout. */
const releaseState = (root: string) => {
  const git = (...args: string[]) => run(["git", ...args], root);
  if (git("rev-parse", "--is-shallow-repository") === "true") throw new Error("Releases need the full history; run git fetch --unshallow");
  const units = releaseUnits(root);
  const product = units.find((unit) => unit.name === productPackage);
  if (!product) throw new Error(`No workspace is named ${productPackage}`);
  const tags = remoteTags(root);

  const productVersion = (commit: string): string | undefined => {
    const path = `${product.dir}/package.json`;
    if (!git("ls-tree", "--name-only", commit, "--", path)) return undefined;
    return (JSON.parse(git("show", `${commit}:${path}`)) as { version?: string }).version;
  };
  /**
   * The product version that a commit releases: every release gives the product a new one. The commit that adds the
   * manifest releases nothing, and older releases, which had none, belong to another workflow.
   */
  const releasedBy = (commit: string): string | undefined => {
    const [, parent] = git("rev-list", "--parents", "--max-count=1", commit).split(" ");
    const before = parent && productVersion(parent);
    const version = before && productVersion(commit);
    return version === before ? undefined : version;
  };
  /** The commit that a unit's current version comes from. A moved package keeps the commit of its tag. */
  const commitOf = ({ dir, version, tagPrefix }: ReleaseUnit): string => {
    const tagged = tags.get(`${tagPrefix}${version}`);
    if (tagged !== undefined) return tagged;
    const commit = git("log", "--first-parent", "-n1", "--format=%H", `-S"version": "${version}"`, "--", `${dir}/package.json`);
    if (!commit) throw new Error(`No commit introduces version ${version} in ${dir}/package.json`);
    return commit;
  };
  const onMain = git("rev-list", "--max-count=1", "origin/main..HEAD") === "";
  return { units, product, tags, head: git("rev-parse", "HEAD"), onMain, releasedBy, commitOf };
};

type ReleaseState = ReturnType<typeof releaseState>;

/**
 * The release that HEAD is, complete also when some of its tags exist, or nothing for any other commit. The branch
 * of the release pull request looks like a release too, but only main releases.
 */
const releaseOfHead = ({ units, product, head, onMain, releasedBy, commitOf }: ReleaseState): Release[] => {
  const released = onMain ? releasedBy(head) : undefined;
  if (released === undefined) return [];
  if (commitOf(product) !== head) throw new Error(`${productTag(released)} already belongs to commit ${commitOf(product)}`);
  return units
    .filter((unit) => commitOf(unit) === head)
    .map(({ name, dir, version, tagPrefix }) => ({ name, dir, version, tag: `${tagPrefix}${version}` }));
};

/** The step outputs of main.yml. Any commit but a release gets a `-next` version and only its sha image tag. */
export const releaseOutputs = (releases: Release[], head: string, productVersion: string, pending: boolean) => {
  const cloud = releases.find((release) => release.name === productPackage);
  return {
    sha12: head.slice(0, 12),
    version: cloud?.version ?? `${productVersion}-next.${head.slice(0, 12)}`,
    tags: JSON.stringify(cloud ? [`v${cloud.version}`] : []),
    released: JSON.stringify(releases.map((release) => release.name)),
    pending: String(pending),
  };
};

export type WorkflowRun = { event: string; status: string; conclusion: string; url: string };
/** The GitHub operations of a release. Tests replace them. */
export type GitHub = {
  /** The file names of a GitHub release, or nothing when it does not exist. */
  assets: (tag: string) => string[] | undefined;
  createRelease: (release: { tag: string; commit: string; title: string; notes: string; latest: boolean }) => void;
  /** The runs of main.yml for one commit. */
  runs: (commit: string) => WorkflowRun[];
  start: (tag: string) => void;
};

export const github = (root: string): GitHub => ({
  assets: (tag) => {
    const view = Bun.spawnSync(["gh", "release", "view", tag, "--json", "assets", "--jq", ".assets[].name"], {
      cwd: root,
      timeout: 60_000,
    });
    if (view.exitCode === 0) return view.stdout.toString().split("\n").filter(Boolean);
    if (view.stderr.toString().includes("release not found")) return undefined;
    throw new Error(`gh release view ${tag} failed: ${view.stderr}`);
  },
  createRelease: ({ tag, commit, title, notes, latest }) => {
    const options = ["--target", commit, "--title", title, "--notes-file", "-", `--latest=${latest}`];
    run(["gh", "release", "create", tag, ...options], root, notes);
  },
  runs: (commit) =>
    JSON.parse(run(["gh", "run", "list", "--workflow", "main.yml", "--commit", commit, "--json", "event,status,conclusion,url"], root)),
  start: (tag) => void run(["gh", "workflow", "run", "main.yml", "--ref", tag], root),
});

/** Creates the tag and the GitHub release in one API call. An existing release stays as it is. */
const publishRelease = (
  { product, tags }: ReleaseState,
  root: string,
  commit: string,
  { name, dir, tag, version }: Release,
  api: GitHub,
) => {
  if (api.assets(tag)) {
    console.error(`${tag} already has a GitHub release.`);
    return;
  }
  const section = changelogSection(run(["git", "show", `${commit}:${dir}/CHANGELOG.md`], root), version);
  // GitHub refuses release notes above 125,000 characters.
  const notes = section.length < 120_000 ? section : `The notes are too long for this page. See \`${dir}/CHANGELOG.md\` at this tag.`;
  // GitHub shows one release as the latest: the newest of the product, never a package or a release finished late.
  const newer = [productTag(product.version), ...tags.keys()].some(
    (other) => /^cloud-v\d+\.\d+\.\d+$/.test(other) && Bun.semver.order(other.slice("cloud-v".length), version) > 0,
  );
  const title = `${tag.slice(0, tag.lastIndexOf("-v"))}: v${version}`;
  api.createRelease({ tag, commit, title, notes, latest: name === productPackage && !newer });
  console.error(`Created ${tag} at ${commit}.`);
};

export const tagRelease = (root: string, api: GitHub): Release[] => {
  const state = releaseState(root);
  const releases = releaseOfHead(state);
  for (const release of releases) publishRelease(state, root, state.head, release, api);
  return releases;
};

export type Resumed = { tag: string; commit: string; state: "started" | "running" | "failed"; url?: string };

/**
 * Finishes the releases of earlier commits: the merge queue landed them together with later commits, GitHub dropped
 * their run from the queue, or the run failed. release.yml uploads `release.json` last, so a release without it is
 * unfinished. It gets one run of its own, on its tag. When it already has a run, a person re-runs the failed jobs
 * there: starting another one on every push would repeat a lasting failure without end.
 */
export const resumeReleases = (root: string, api: GitHub, requested = ""): Resumed[] => {
  const state = releaseState(root);
  const { units, product, tags, head, releasedBy, commitOf } = state;
  if (requested) {
    const tag = productTag(requested);
    const commit = tags.get(tag);
    if (!commit) throw new Error(`${tag} has no tag on the remote. Without --version, resume finds a release that has none yet.`);
    if (releasedBy(commit) !== requested) throw new Error(`${tag} was released by an older workflow, which cannot run again.`);
    api.start(tag);
    return [{ tag, commit, state: "started" }];
  }
  return [...new Set(units.map(commitOf))].flatMap((commit): Resumed[] => {
    const version = commit === head ? undefined : releasedBy(commit);
    if (version === undefined) return [];
    const tag = productTag(version);
    if (api.assets(tag)?.includes("release.json")) return [];
    publishRelease(state, root, commit, { name: product.name, dir: product.dir, tag, version }, api);
    // A newer push drops a waiting run from the queue, which GitHub also calls cancelled. Any other run stays the only one.
    const owner = api.runs(commit).find((item) => item.event === "workflow_dispatch" || item.conclusion !== "cancelled");
    if (owner) return [{ tag, commit, state: owner.status === "completed" ? "failed" : "running", url: owner.url }];
    api.start(tag);
    return [{ tag, commit, state: "started" }];
  });
};

/** Reads like the real API and writes nothing. */
const dryRun = (api: GitHub): GitHub => ({
  ...api,
  createRelease: ({ tag, commit }) => console.error(`Would create ${tag} at ${commit}.`),
  start: (tag) => console.error(`Would start main.yml on ${tag}.`),
});

const usage = `usage: bun scripts/release.ts version
       bun scripts/release.ts tag [--dry-run]
       bun scripts/release.ts resume [--version X.Y.Z] [--dry-run]`;

if (import.meta.main) {
  const [command, ...args] = Bun.argv.slice(2);
  const api = args.includes("--dry-run") ? dryRun(github(workspaceRoot)) : github(workspaceRoot);
  if (command === "version") {
    if (pendingEntries().length === 0) {
      console.log("No entry in .changeset names a package; nothing to version.");
    } else {
      writeRelease();
      for (const { name, version } of releaseUnits()) console.log(`${name} ${version}`);
    }
  } else if (command === "tag") {
    const releases = tagRelease(workspaceRoot, api);
    const product = releaseUnits().find((unit) => unit.name === productPackage)?.version ?? "";
    const outputs = releaseOutputs(releases, run(["git", "rev-parse", "HEAD"], workspaceRoot), product, pendingEntries().length > 0);
    for (const [key, value] of Object.entries(outputs)) console.log(`${key}=${value}`);
  } else if (command === "resume") {
    const requested = args.includes("--version") ? (args[args.indexOf("--version") + 1] ?? "") : "";
    const resumed = resumeReleases(workspaceRoot, api, requested);
    if (resumed.length === 0) console.log("Every earlier release is finished.");
    for (const { tag, state, url } of resumed) {
      if (state === "started") console.log(`Started main.yml on ${tag}.`);
      else if (state === "running") console.log(`${tag} is still running: ${url}`);
      else console.log(`::warning title=Unfinished release::${tag} is not finished. Re-run the failed jobs of ${url}`);
    }
  } else {
    console.log(usage);
    process.exit(command === "--help" ? 0 : 2);
  }
}
