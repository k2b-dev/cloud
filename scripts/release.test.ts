import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { bumped, entry, releaseRepository } from "./fixtures/release-repository";
import {
  applyVersions,
  changelogSection,
  dueRelease,
  existingRelease,
  gitState,
  parseEntry,
  pendingEntries,
  releaseOutputs,
  run,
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

describe("tag", () => {
  /** A release commit on main; `origin` is a second repository that only holds tags. */
  const release = (bumps: Record<string, string>) => {
    repository.commit("entry", { ".changeset/a.md": entry(bumps) });
    applyVersions(repository.root);
    return repository.commit("chore: release main");
  };
  const tag = (name: string, commit: string) => {
    repository.git("tag", name, commit);
    repository.git("push", "--quiet", "origin", name);
  };
  const plan = (since = "") => dueRelease(gitState(repository.root, since));
  const tagsOf = (found: ReturnType<typeof plan>) => found?.releases.map((item) => item.tag);
  const currentTags = () => releaseUnits(repository.root).map((unit) => `${unit.tagPrefix}${unit.version}`);

  beforeEach(() => {
    run(["git", "init", "--quiet", "--bare", ".git/origin.git"], repository.root);
    repository.git("remote", "add", "origin", join(repository.root, ".git/origin.git"));
    for (const name of currentTags()) tag(name, "HEAD");
  });

  test("a normal push releases nothing and names the build after the commit", () => {
    const before = repository.git("rev-parse", "HEAD");
    const head = repository.commit("feature", { "packages/ui/src/index.ts": "" });
    const found = plan(before);
    expect(found).toBeUndefined();
    expect(releaseOutputs(found, head, "0.96.0", true)).toEqual({
      sha: head,
      sha12: head.slice(0, 12),
      version: `0.96.0-next.${head.slice(0, 12)}`,
      tags: "[]",
      released: "[]",
      pending: "true",
    });
  });

  test("a merged release is due at its own commit, also when the push carries later commits", () => {
    const before = repository.git("rev-parse", "HEAD");
    const commit = release({ "@k2b/ssr": "patch" });
    repository.commit("later");
    const found = plan(before);
    const versions = repository.versions();
    expect(found?.commit).toBe(commit);
    expect(tagsOf(found)?.toSorted()).toEqual(
      [
        `cloud-v${versions[product]}`,
        `npm-cloud-v${versions["@k2b/cloud"]}`,
        `npm-editor-v${versions["@k2b/editor"]}`,
        `npm-ssr-v${versions["@k2b/ssr"]}`,
        `npm-ui-v${versions["@k2b/ui"]}`,
      ].toSorted(),
    );
    const outputs = releaseOutputs(found, "f".repeat(40), "", false);
    expect(outputs).toMatchObject({ sha: commit, version: versions[product], tags: `["v${versions[product]}"]`, pending: "false" });
    expect(JSON.parse(outputs.released)).toContain(product);
  });

  test("the next push finishes a release whose own run was dropped", () => {
    const commit = release({ "@k2b/ssr": "patch" });
    const tags = tagsOf(plan())?.toSorted();
    repository.commit("next push");
    expect(plan(commit)?.commit).toBe(commit);
    expect(tagsOf(plan(commit))?.toSorted()).toEqual(tags);
  });

  test("the next push finishes a release that stopped between two tags with everything it contains", () => {
    const commit = release({ "@k2b/ssr": "patch" });
    const tags = tagsOf(plan()) ?? [];
    const version = repository.versions()[product];
    tag(`cloud-v${version}`, commit);
    const head = repository.commit("next push");
    const found = plan(commit);
    expect(found?.commit).toBe(commit);
    expect(tagsOf(found)).toEqual(tags);
    // Without the product, this run would build neither its images nor its CLI.
    expect(releaseOutputs(found, head, version ?? "", false)).toMatchObject({ sha: commit, version, tags: `["v${version}"]` });
  });

  test("the same push finds its tagged release again; a later push leaves it alone", () => {
    const before = repository.git("rev-parse", "HEAD");
    const commit = release({ "@k2b/ssr": "patch" });
    const tags = tagsOf(plan(before)) ?? [];
    for (const name of tags) tag(name, commit);
    expect(plan(before)).toMatchObject({ commit });
    expect(tagsOf(plan(before))).toEqual(tags);
    repository.commit("next push");
    expect(plan(commit)).toBeUndefined();
    expect(plan()).toBeUndefined();
  });

  test("a moved package introduces its version again, but the tag stays where it is", () => {
    const before = repository.git("rev-parse", "HEAD");
    const root = readFileSync(join(repository.root, "package.json"), "utf8").replace('"packages/*"', '"packages/*", "libraries/*"');
    const ssr = readFileSync(join(repository.root, "packages/ssr/package.json"), "utf8");
    repository.git("rm", "--quiet", "packages/ssr/package.json");
    repository.commit("move", { "package.json": root, "libraries/ssr/package.json": ssr });
    expect(releaseUnits(repository.root).find((unit) => unit.name === "@k2b/ssr")).toMatchObject({
      dir: "libraries/ssr",
      tagPrefix: "npm-ssr-v",
    });
    expect(plan(before)).toBeUndefined();
  });

  test("a resumed release has the tags of its commit, not the versions on main", () => {
    const commit = release({ "@k2b/ssr": "patch" });
    const version = repository.versions()[product] ?? "";
    for (const name of [`cloud-v${version}`, `npm-ssr-v${repository.versions()["@k2b/ssr"]}`]) tag(name, commit);
    release({ [product]: "minor" });
    const state = gitState(repository.root, "");
    expect(existingRelease(version, state)).toMatchObject({ commit, releases: [{ name: product, version }, { name: "@k2b/ssr" }] });
    expect(() => existingRelease("9.9.9", state)).toThrow("cloud-v9.9.9 has no tag on the remote");
  });
});
