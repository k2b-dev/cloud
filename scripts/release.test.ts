import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bumped, entry, releaseRepository } from "./fixtures/release-repository";
import {
  applyVersions,
  changelogSection,
  type GitHub,
  isEntryFile,
  parseEntry,
  pendingEntries,
  releaseOutputs,
  resumeReleases,
  run,
  tagRelease,
  type WorkflowRun,
  writeRelease,
} from "./release";
import { releaseUnits, workspaceManifests } from "./workspace";

const product = "@k2b/cloud-product";
let repository: ReturnType<typeof releaseRepository>;
beforeEach(() => {
  repository = releaseRepository();
});
afterEach(() => repository.remove());

type Manifest = { name: string; version?: string; private?: boolean } & Record<string, Record<string, string> | undefined>;
const manifest = (dir: string): Manifest => JSON.parse(readFileSync(join(repository.root, dir, "package.json"), "utf8"));

describe("version", () => {
  test("writes versions, exact pins and changelogs, and touches nothing without a version of its own", () => {
    const before = repository.versions();
    repository.commit("entries", {
      ".changeset/a.md": entry({ "@k2b/ssr": "patch" }, "Islands keep their focus."),
      ".changeset/b.md": entry({ [product]: "minor" }, "Mail has a new list."),
      ".changeset/c.md": entry({}, "Only a comment."),
    });
    applyVersions(repository.root);

    expect(repository.versions()).toEqual({
      ...before,
      "@k2b/ssr": bumped(before["@k2b/ssr"], "patch"),
      "@k2b/ui": bumped(before["@k2b/ui"], "patch"),
      "@k2b/editor": bumped(before["@k2b/editor"], "patch"),
      "@k2b/cloud": bumped(before["@k2b/cloud"], "patch"),
      [product]: bumped(before[product], "minor"),
    });
    const after = repository.versions();
    for (const { dir } of releaseUnits(repository.root))
      for (const section of ["dependencies", "devDependencies"])
        for (const [name, spec] of Object.entries(manifest(dir)[section] ?? {}))
          if (after[name] && spec !== "workspace:*") expect(`${dir} ${name} ${spec}`).toBe(`${dir} ${name} ${after[name]}`);

    expect(pendingEntries(repository.root)).toEqual([]);
    expect(readdirSync(join(repository.root, ".changeset"))).toEqual(["config.json"]);
    const changed = repository.git("status", "--porcelain", "--untracked-files=all").split("\n");
    const dirs = [...new Set(changed.map((line) => line.trim().split(" ").at(-1)?.split("/").slice(0, 2).join("/")))].toSorted();
    expect(dirs).toEqual([
      ".changeset/a.md",
      ".changeset/b.md",
      ".changeset/c.md",
      "apps/cloud",
      "packages/cloud",
      "packages/editor",
      "packages/ssr",
      "packages/ui",
    ]);
    const changelog = readFileSync(join(repository.root, "apps/cloud/CHANGELOG.md"), "utf8");
    expect(changelogSection(changelog, after[product] ?? "")).toContain("Mail has a new list.");
  });

  test("moves the published peer range of @k2b/ui with every @k2b/ssr release", () => {
    const peer = () => manifest("packages/ui").peerDependencies?.["@k2b/ssr"];
    for (const bump of ["patch", "minor"] as const) {
      const expected = bumped(repository.versions()["@k2b/ssr"], bump);
      repository.commit(bump, { ".changeset/a.md": entry({ "@k2b/ssr": bump }) });
      applyVersions(repository.root);
      expect(peer()).toBe(`^${expected}`);
    }
  });

  test("a breaking change below 1.0 stays below 1.0", () => {
    const before = repository.versions();
    repository.commit("breaking", { ".changeset/a.md": entry({ "@k2b/stdlib": "minor" }, "**Breaking:** Removes `sum`.") });
    applyVersions(repository.root);
    expect(repository.versions()["@k2b/stdlib"]).toBe(bumped(before["@k2b/stdlib"], "minor"));
    expect(repository.versions()["@k2b/ui"]).toBe(bumped(before["@k2b/ui"], "patch"));
  });
});

test("only the product and the published packages have a version to release", () => {
  const names = releaseUnits(repository.root).map(({ name }) => name);
  expect(names.toSorted()).toEqual([product, "@k2b/cloud", "@k2b/editor", "@k2b/ssr", "@k2b/stdlib", "@k2b/ui"].toSorted());
  // A new workspace that Changesets does not ignore would appear in the release pull request.
  repository.commit("one entry for everything", { ".changeset/a.md": entry(Object.fromEntries(names.map((name) => [name, "patch"]))) });
  const before = Object.fromEntries(workspaceManifests(repository.root).map((dir) => [dir, manifest(dir).version]));
  applyVersions(repository.root);
  const versioned = Object.keys(before).filter((dir) => manifest(dir).version !== before[dir]);
  expect(versioned.map((dir) => manifest(dir).name).toSorted()).toEqual(names.toSorted());
  expect(workspaceManifests(repository.root).filter((dir) => existsSync(join(repository.root, dir, "CHANGELOG.md")))).toEqual(versioned);
});

describe("parseEntry", () => {
  test("reads packages, bumps and the text", () => {
    expect(parseEntry("a.md", '---\n"@k2b/ui": minor\n"@k2b/ssr": patch\n---\n\nText\n\n- more\n')).toEqual({
      file: "a.md",
      releases: { "@k2b/ui": "minor", "@k2b/ssr": "patch" },
      text: "Text\n\n- more",
    });
    expect(parseEntry("a.md", "---\n---\n\nReason.\n")).toEqual({ file: "a.md", releases: {}, text: "Reason." });
  });

  test("names the file that it cannot read", () => {
    expect(() => parseEntry("a.md", "Text")).toThrow('a.md must start with a "---" block');
    expect(() => parseEntry("a.md", "---\n@k2b/ui: minor\n---\nText")).toThrow('a.md: write one quoted "package": bump per line');
    expect(() => parseEntry("a.md", "---\n- minor\n---\nText")).toThrow('a.md: write one quoted "package": bump per line');
  });
});

test("changelogSection reads the headings of both release tools and keeps subheadings", () => {
  const changelog = "# Changelog\n\n## 1.1.0\n\n### Minor Changes\n\n- New\n\n## [1.0.0](https://example.org) (2026-01-01)\n\n* Old\n";
  expect(changelogSection(changelog, "1.1.0")).toBe("### Minor Changes\n\n- New");
  expect(changelogSection(changelog, "1.0.0")).toBe("* Old");
  expect(() => changelogSection(changelog, "1.0")).toThrow("The changelog has no section for 1.0");
});

test("an entry is a lowercase Markdown file directly in .changeset, as Changesets reads it", () => {
  const names = ["mail-lists.md", "README.md", "AGENTS.md", ".hidden.md", "pre/a.md", "config.json"];
  expect(names.filter((name) => isEntryFile(`.changeset/${name}`))).toEqual(["mail-lists.md"]);
});

test("a release also updates the lockfile, without the network", () => {
  const before = repository.versions()["@k2b/ssr"];
  repository.commit("entry", { ".changeset/a.md": entry({ "@k2b/ssr": "patch" }) });
  writeRelease(repository.root);
  const lockfile = readFileSync(join(repository.root, "bun.lock"), "utf8");
  expect(lockfile).toContain(`"name": "@k2b/ssr",\n      "version": "${bumped(before, "patch")}"`);
});

describe("releases", () => {
  type Created = Parameters<GitHub["createRelease"]>[0];
  let created: Created[];
  let started: string[];
  let runs: Record<string, WorkflowRun[]>;
  let assets: Map<string, string[]>;
  /** GitHub with these releases and runs. Creating a release creates its tag, as the real API does. */
  const api: GitHub = {
    assets: (tag) => assets.get(tag),
    createRelease: (release) => {
      created.push(release);
      assets.set(release.tag, []);
      tag(release.tag, release.commit);
    },
    runs: (commit) => runs[commit] ?? [],
    start: (name) => void started.push(name),
  };
  const mainRun = (conclusion: string, status = "completed", event = "push"): WorkflowRun => ({
    event,
    status,
    conclusion,
    url: "https://example.org/run",
  });

  const tag = (name: string, commit: string) => {
    repository.git("tag", "--force", name, commit);
    repository.git("push", "--quiet", "origin", name);
  };
  const push = (message: string, files: Record<string, string> = {}) => {
    const commit = repository.commit(message, files);
    repository.git("push", "--quiet", "origin", "HEAD:main");
    return commit;
  };
  /** The commit of a merged release pull request. */
  const release = (bumps: Record<string, string> = { "@k2b/ssr": "patch" }) => {
    push("entry", { ".changeset/a.md": entry(bumps) });
    applyVersions(repository.root);
    return push("chore: release main");
  };
  const productTag = () => `cloud-v${repository.versions()[product]}`;
  const names = (releases: { name: string }[]) => releases.map(({ name }) => name).toSorted();
  const releasedWithSsr = [product, "@k2b/cloud", "@k2b/editor", "@k2b/ssr", "@k2b/ui"].toSorted();
  /** What a new run of main.yml does on this commit, or on this tag. */
  const runOn = (ref: string) => {
    repository.git("checkout", "--quiet", "--detach", ref);
    return tagRelease(repository.root, api);
  };

  beforeEach(() => {
    created = [];
    started = [];
    runs = {};
    assets = new Map();
    run(["git", "init", "--quiet", "--bare", ".git/origin.git"], repository.root);
    repository.git("remote", "add", "origin", join(repository.root, ".git/origin.git"));
    repository.git("push", "--quiet", "--set-upstream", "origin", "main");
    for (const { tagPrefix, version } of releaseUnits(repository.root)) {
      tag(`${tagPrefix}${version}`, "HEAD");
      assets.set(`${tagPrefix}${version}`, ["release.json"]);
    }
  });

  test("a normal push releases nothing and names the build after the commit", () => {
    const head = push("feature", { "packages/ui/src/index.ts": "" });
    expect(tagRelease(repository.root, api)).toEqual([]);
    expect(resumeReleases(repository.root, api)).toEqual([]);
    expect({ created, started }).toEqual({ created: [], started: [] });
    expect(releaseOutputs([], head, "0.96.0", true)).toEqual({
      sha12: head.slice(0, 12),
      version: `0.96.0-next.${head.slice(0, 12)}`,
      tags: "[]",
      released: "[]",
      pending: "true",
    });
  });

  test("the run of a release commit creates its tags and GitHub releases", () => {
    const commit = release();
    const releases = tagRelease(repository.root, api);
    const versions = repository.versions();
    expect(names(releases)).toEqual(releasedWithSsr);
    expect(created.map((item) => item.tag).toSorted()).toEqual(
      [
        `cloud-v${versions[product]}`,
        `npm-cloud-v${versions["@k2b/cloud"]}`,
        `npm-editor-v${versions["@k2b/editor"]}`,
        `npm-ssr-v${versions["@k2b/ssr"]}`,
        `npm-ui-v${versions["@k2b/ui"]}`,
      ].toSorted(),
    );
    expect(created.every((item) => item.commit === commit)).toBe(true);
    // GitHub shows one release as the latest, and that is never a package.
    expect(created.filter((item) => item.latest).map((item) => item.tag)).toEqual([productTag()]);
    expect(created.find((item) => item.tag.startsWith("npm-ssr-v"))?.notes).toContain("Something changed.");
    expect(releaseOutputs(releases, commit, "", false)).toMatchObject({ version: versions[product], tags: `["v${versions[product]}"]` });
    // Its own run finishes it, so nothing starts a second one.
    expect(resumeReleases(repository.root, api)).toEqual([]);
  });

  test("a repeated run still knows the whole release, whatever the first attempt left behind", () => {
    release();
    const first = tagRelease(repository.root, api);
    const all = created.length;
    // Every tag exists: a later job failed.
    expect(tagRelease(repository.root, api)).toEqual(first);
    expect(created).toHaveLength(all);
    // Only some tags exist: the job itself stopped.
    const [kept, ...missing] = created.map((item) => item.tag);
    for (const name of missing) {
      repository.git("push", "--quiet", "--delete", "origin", name);
      assets.delete(name);
    }
    created = [];
    expect(tagRelease(repository.root, api)).toEqual(first);
    expect(created.map((item) => item.tag)).toEqual(missing);
    expect(created.map((item) => item.tag)).not.toContain(kept);
  });

  test("a push with later commits builds its own commit and starts the release on its tag", () => {
    const commit = release();
    const head = push("later");
    // npm and GitHub would name this commit as the source of the release.
    expect(tagRelease(repository.root, api)).toEqual([]);
    expect(releaseOutputs([], head, "0.97.0", false)).toMatchObject({ sha12: head.slice(0, 12), tags: "[]", released: "[]" });
    expect(resumeReleases(repository.root, api)).toEqual([{ tag: productTag(), commit, state: "started" }]);
    expect(started).toEqual([productTag()]);
    expect(created).toMatchObject([{ tag: productTag(), commit, latest: true }]);
    // The new run checks out the tag and releases everything.
    expect(names(runOn(productTag()))).toEqual(releasedWithSsr);
    expect(created.every((item) => item.commit === commit)).toBe(true);
  });

  test("a release stays due until release.json exists, but gets only one run", () => {
    const commit = release();
    tagRelease(repository.root, api);
    push("later");
    // GitHub dropped the run of the release from the queue.
    runs[commit] = [mainRun("cancelled")];
    expect(resumeReleases(repository.root, api)).toMatchObject([{ state: "started" }]);
    runs[commit].unshift(mainRun("", "in_progress", "workflow_dispatch"));
    expect(resumeReleases(repository.root, api)).toMatchObject([{ state: "running" }]);
    runs[commit][0] = mainRun("failure", "completed", "workflow_dispatch");
    expect(resumeReleases(repository.root, api)).toMatchObject([{ state: "failed", url: "https://example.org/run" }]);
    // A person cancelled the started run. Only the queue may drop a run without a decision.
    runs[commit][0] = mainRun("cancelled", "completed", "workflow_dispatch");
    expect(resumeReleases(repository.root, api)).toMatchObject([{ state: "failed" }]);
    expect(started).toHaveLength(1);
    assets.set(productTag(), ["checksums.txt", "release.json"]);
    expect(resumeReleases(repository.root, api)).toEqual([]);
  });

  test("the failed run of a push is reported and not replaced", () => {
    const commit = release();
    tagRelease(repository.root, api);
    push("later");
    runs[commit] = [mainRun("failure")];
    expect(resumeReleases(repository.root, api)).toEqual([{ tag: productTag(), commit, state: "failed", url: "https://example.org/run" }]);
    expect(started).toEqual([]);
  });

  test("two unfinished releases each get a run, and the older one is never the latest", () => {
    const older = release({ "@k2b/ssr": "patch" });
    const olderTag = productTag();
    const newer = release({ [product]: "minor" });
    const newerTag = productTag();
    push("later");
    // By version, not by letter: after 0.99 comes 0.100.
    expect(resumeReleases(repository.root, api).toSorted((a, b) => a.tag.localeCompare(b.tag, "en", { numeric: true }))).toEqual([
      { tag: olderTag, commit: older, state: "started" },
      { tag: newerTag, commit: newer, state: "started" },
    ]);
    expect(created.filter((item) => item.latest).map((item) => item.tag)).toEqual([newerTag]);
    expect(runOn(olderTag).map((item) => item.tag)).toContain(olderTag);
    expect(created.filter((item) => item.latest).map((item) => item.tag)).toEqual([newerTag]);
  });

  test("--version starts a release again on its tag, also when some package tags are missing", () => {
    const commit = release();
    const version = repository.versions()[product] ?? "";
    tag(productTag(), commit);
    assets.set(productTag(), ["release.json"]);
    release({ [product]: "minor" });
    expect(resumeReleases(repository.root, api, version)).toEqual([{ tag: `cloud-v${version}`, commit, state: "started" }]);
    expect(names(runOn(`cloud-v${version}`))).toEqual(releasedWithSsr);
  });

  test("--version refuses a release that it cannot run again", () => {
    expect(() => resumeReleases(repository.root, api, "9.9.9")).toThrow("cloud-v9.9.9 has no tag on the remote");
    // The first commit of this repository stands for a release from before Changesets.
    const version = repository.versions()[product] ?? "";
    expect(() => resumeReleases(repository.root, api, version)).toThrow("was released by an older workflow");
    expect(started).toEqual([]);
  });

  test("a moved package and a new product manifest release nothing", () => {
    const root = readFileSync(join(repository.root, "package.json"), "utf8");
    const ssr = readFileSync(join(repository.root, "packages/ssr/package.json"), "utf8");
    repository.git("rm", "--quiet", "packages/ssr/package.json");
    push("move", { "package.json": root.replace('"packages/*"', '"packages/*", "libraries/*"'), "libraries/ssr/package.json": ssr });
    expect(releaseUnits(repository.root).find((unit) => unit.name === "@k2b/ssr")).toMatchObject({
      dir: "libraries/ssr",
      tagPrefix: "npm-ssr-v",
    });
    expect(tagRelease(repository.root, api)).toEqual([]);

    const manifestFile = join(repository.root, "apps/cloud/package.json");
    const content = readFileSync(manifestFile, "utf8");
    repository.git("rm", "--quiet", "apps/cloud/package.json");
    push("without the product");
    const added = push("add the product", { "apps/cloud/package.json": content });
    repository.git("push", "--quiet", "--delete", "origin", productTag());
    expect(tagRelease(repository.root, api)).toEqual([]);
    push("later");
    expect(resumeReleases(repository.root, api)).toEqual([]);
    expect(repository.git("log", "-n1", "--format=%H", "--", "apps/cloud/package.json")).toBe(added);
    expect({ created, started }).toEqual({ created: [], started: [] });
  });

  test("the branch of the release pull request releases nothing", () => {
    push("entry", { ".changeset/a.md": entry({ "@k2b/ssr": "patch" }) });
    applyVersions(repository.root);
    repository.commit("chore: release main");
    expect(tagRelease(repository.root, api)).toEqual([]);
    expect(created).toEqual([]);
  });

  test("a checkout without the history is an error, not a commit without a release", () => {
    release();
    push("later");
    const clone = join(repository.root, ".git/shallow");
    run(
      ["git", "clone", "--quiet", "--branch", "main", "--depth", "1", `file://${join(repository.root, ".git/origin.git")}`, clone],
      repository.root,
    );
    expect(() => tagRelease(clone, api)).toThrow("Releases need the full history");
  });
});
