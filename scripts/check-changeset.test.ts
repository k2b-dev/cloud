import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkChangesets, entryFindings, requirement } from "./check-changeset";
import { bumped, entry, releaseRepository } from "./fixtures/release-repository";
import { parseEntry, writeRelease } from "./release";
import { releaseImages, releaseUnits, unreleasedWorkspaces, workspaceManifests, workspacePackages, workspaceRoot } from "./workspace";

const product = "@k2b/cloud-product";
let repository: ReturnType<typeof releaseRepository>;
beforeEach(() => {
  repository = releaseRepository();
});
afterEach(() => repository.remove());

/** Commits these files as one pull request on top of main and checks it. */
const check = async (files: Record<string, string>, options: { event?: string; author?: string } = {}) => {
  const base = repository.git("rev-parse", "HEAD");
  repository.commit("change", files);
  const { release, findings, notes, next } = await checkChangesets({ root: repository.root, base, ...options });
  return { release, findings, notes, next: Object.fromEntries(next.map(({ name, version }) => [name, version])) };
};

/** The versions after a patch of exactly these packages. */
const patched = (...names: string[]) => {
  const versions = repository.versions();
  return Object.fromEntries(names.map((name) => [name, bumped(versions[name], "patch")]));
};

describe("a pull request with the right entry", () => {
  test("a stdlib fix releases stdlib, its published dependents and Cloud", async () => {
    const expected = patched(product, "@k2b/cloud", "@k2b/editor", "@k2b/stdlib", "@k2b/ui");
    expect(await check({ "packages/stdlib/src/dates.ts": "export {};", ".changeset/fix.md": entry({ "@k2b/stdlib": "patch" }) })).toEqual({
      release: false,
      findings: [],
      notes: [],
      next: expected,
    });
  });

  test("an application change releases Cloud alone", async () => {
    const expected = patched(product);
    expect(
      await check({ "apps/cloud/services/mail/src/index.ts": "export {};", ".changeset/mail.md": entry({ [product]: "patch" }) }),
    ).toEqual({
      release: false,
      findings: [],
      notes: [],
      next: expected,
    });
  });

  test("a platform feature releases @k2b/cloud and, with a patch, the product that ships it", async () => {
    const expected = { ...patched(product), "@k2b/cloud": bumped(repository.versions()["@k2b/cloud"], "minor") };
    expect(await check({ "packages/cloud/src/index.ts": "export {};", ".changeset/a.md": entry({ "@k2b/cloud": "minor" }) })).toEqual({
      release: false,
      findings: [],
      notes: [],
      next: expected,
    });
  });
});

describe("a pull request without the right entry", () => {
  test("a missing entry names the package and shows how to write it", async () => {
    const { findings, next } = await check({
      "apps/cloud/services/mail/src/index.ts": "export {};",
      "apps/cloud/services/mail/src/b.ts": "export {};",
    });
    expect(findings).toEqual([
      `apps/cloud/services/mail/src/b.ts and 1 more changed, but no entry of this pull request names ${product}. Add .changeset/<any-name>.md:\n\n---\n"${product}": patch\n---\n\nOne sentence that says what changes for the person who uses it.`,
    ]);
    expect(next).toEqual({});
  });

  test("an entry for another package does not count", async () => {
    const { findings } = await check({ "packages/ui/src/index.ts": "export {};", ".changeset/a.md": entry({ "@k2b/stdlib": "patch" }) });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toStartWith("packages/ui/src/index.ts changed, but no entry of this pull request names @k2b/ui.");
  });

  test("an entry that is already on main does not count", async () => {
    repository.commit("earlier", { ".changeset/earlier.md": entry({ "@k2b/ui": "patch" }) });
    expect((await check({ "packages/ui/src/index.ts": "export {};" })).findings).toHaveLength(1);
  });

  test("an empty entry does not cover shipped code", async () => {
    const { findings } = await check({ "packages/ui/src/index.ts": "export {};", ".changeset/a.md": entry({}, "Refactoring.") });
    expect(findings).toHaveLength(1);
  });

  test("an unreadable entry is a finding", async () => {
    const { findings } = await check({ ".changeset/a.md": "Text without a package block.\n" });
    expect(findings).toEqual(['.changeset/a.md must start with a "---" block that names packages, or an empty one']);
  });
});

describe("a pull request that releases nothing", () => {
  test("tests, scripts, workflows and contributor pages need no entry", async () => {
    expect(
      await check({
        "packages/ui/src/index.test.ts": "",
        "apps/cloud/services/chat/src/frontend/chat.browser-harness.tsx": "",
        "scripts/tool.ts": "",
        ".github/workflows/ci.yml": "",
        "apps/cloud/docs/docs/en/contributing/testing.md": "",
        "AGENTS.md": "",
      }),
    ).toEqual({ release: false, findings: [], notes: [], next: {} });
  });

  test("a root or build file needs an entry, and an empty one with a reason is enough", async () => {
    const files = { "apps/cloud/Dockerfile": "", "apps/cloud/services/runner/Dockerfile": "" };
    const { findings } = await check(files);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toStartWith("apps/cloud/Dockerfile can change what Cloud ships.");
    expect(await check({ "apps/cloud/Dockerfile": "# comment", ".changeset/a.md": entry({}, "Only a comment.") })).toEqual({
      release: false,
      findings: [],
      notes: [],
      next: {},
    });
  });

  test("an entry without a text says nothing", async () => {
    const { findings } = await check({ ".changeset/a.md": entry({}, ""), ".changeset/b.md": entry({ "@k2b/ui": "patch" }, "") });
    expect(findings).toEqual([
      '.changeset/a.md has no text. Say why nothing is released below the second "---".',
      '.changeset/b.md has no text. Say what changes below the second "---".',
    ]);
  });
});

describe("a pull request that deletes an entry", () => {
  /** An unreleased change on main, and a pull request that deletes its entry and commits these files. */
  const revert = async (files: Record<string, string>) => {
    const base = repository.commit("feature", { "packages/ui/src/index.ts": "new", ".changeset/a.md": entry({ "@k2b/ui": "minor" }) });
    repository.git("rm", "--quiet", ".changeset/a.md");
    repository.commit("revert", files);
    return (await checkChangesets({ root: repository.root, base })).findings;
  };

  test("the deleted entry covers no change of its package", async () => {
    const findings = await revert({ "packages/ui/src/other.ts": "" });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toStartWith("packages/ui/src/other.ts changed, but no entry of this pull request names @k2b/ui.");
    expect(findings[0]).toEndWith(
      "This pull request deletes .changeset/a.md. If it takes that change back, add an entry without a package that says so.",
    );
  });

  test("the deleted entry covers no other file either", async () => {
    expect((await revert({ "apps/cloud/Dockerfile": "" }))[0]).toStartWith("apps/cloud/Dockerfile can change what Cloud ships.");
  });

  test("a revert says in an empty entry that nothing is released", async () => {
    const files = { "packages/ui/src/index.ts": "old", ".changeset/b.md": entry({}, "Takes the new list back before its release.") };
    expect(await revert(files)).toEqual([]);
  });

  test("the empty entry of a revert covers only the packages of the deleted one", async () => {
    const findings = await revert({ "packages/ssr/src/index.ts": "", ".changeset/b.md": entry({}, "Takes the new list back.") });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toStartWith("packages/ssr/src/index.ts changed, but no entry of this pull request names @k2b/ssr.");
  });
});

test("only entries, the guide and the configuration belong into .changeset, also in the merge queue", async () => {
  // Changesets reads pre/ and skips the hidden and the uppercase name without a word.
  const stray = [".changeset/.hidden.md", ".changeset/AGENTS.md", ".changeset/note.txt", ".changeset/pre/a.md"];
  const content = entry({ "@k2b/ui": "patch" });
  const files = { ".changeset/README.md": "Guide", ...Object.fromEntries(stray.map((file) => [file, content])) };
  const expected = stray.map(
    (file) => `${file} is no release entry. Put an entry directly into .changeset/, with a lowercase name such as mail-lists.md.`,
  );
  expect((await check(files, { event: "merge_group" })).findings).toEqual(expected);
  // Later pull requests see them too, so they cannot stay unnoticed.
  expect((await check({ "scripts/tool.ts": "" })).findings).toEqual(expected);
});

test("Dependabot gets a note instead of a red check, but only for dependency files", async () => {
  const author = "dependabot[bot]";
  const update = await check(
    { "packages/ssr/package.json": repository.git("show", "HEAD:packages/ssr/package.json") + "\n\n" },
    { author },
  );
  expect(update.findings).toEqual([]);
  expect(update.notes).toHaveLength(1);
  expect((await check({ "packages/ssr/src/index.ts": "" }, { author })).findings).toHaveLength(1);
});

test("the merge queue does not ask for entries again", async () => {
  expect((await check({ "packages/ui/src/index.ts": "" }, { event: "merge_group" })).findings).toEqual([]);
});

describe("the release pull request", () => {
  const release = () => {
    const base = repository.git("rev-parse", "HEAD");
    writeRelease(repository.root);
    repository.commit("chore: release main");
    return base;
  };
  /** Commits a release pull request in which this file was edited. */
  const edited = (file: string, edit: (content: string) => string) => {
    const base = release();
    const content = readFileSync(join(repository.root, file), "utf8");
    expect(edit(content)).not.toBe(content);
    repository.commit("edit", { [file]: edit(content) });
    return base;
  };
  const findings = async (base: string, event = "pull_request") => (await checkChangesets({ root: repository.root, base, event })).findings;

  test("passes when it is what the entries give, and lists the versions", async () => {
    const expected = patched(product, "@k2b/cloud", "@k2b/editor", "@k2b/ui");
    repository.commit("a", { ".changeset/a.md": entry({ "@k2b/ui": "patch" }), ".changeset/b.md": entry({}, "Nothing.") });
    const result = await checkChangesets({ root: repository.root, base: release() });
    expect({ ...result, next: Object.fromEntries(result.next.map(({ name, version }) => [name, version])) }).toEqual({
      release: true,
      findings: [],
      notes: [],
      next: expected,
    });
  });

  test("is out of date once another merge brings an entry", async () => {
    repository.commit("a", { ".changeset/a.md": entry({ "@k2b/ui": "patch" }) });
    release();
    const released = repository.git("rev-parse", "HEAD");
    // The merge queue applies the release on top of the merge ahead of it.
    repository.git("checkout", "--quiet", "HEAD^");
    const ahead = repository.commit("b", { ".changeset/b.md": entry({ "@k2b/ssr": "minor" }) });
    repository.git("cherry-pick", released);
    const found = await findings(ahead, "merge_group");
    expect(found).toContainEqual(expect.stringMatching(/^@k2b\/ssr is .*The release pull request is out of date/));
    expect(found).toContain(
      ".changeset/b.md is not part of this release. The release pull request is out of date; wait until Main has refreshed it.",
    );
  });

  test("every file that a release writes has to be what the entries give", async () => {
    const text = "Islands keep their focus.";
    const stale =
      "is not what the entries on the base branch give. The release pull request is out of date; wait until Main has refreshed it.";
    const cases: [file: string, edit: (content: string) => string][] = [
      // Without its section, the release has no notes and its run stops after the first tags.
      ["packages/ssr/CHANGELOG.md", (content) => content.replace(/## [\s\S]*/, "")],
      ["packages/ssr/CHANGELOG.md", (content) => content.replace(text, "Something else.")],
      ["packages/editor/package.json", (content) => content.replace(/("@k2b\/ui": ")[^"]+/, "$10.1.0")],
      ["packages/ui/package.json", (content) => content.replace(/("@k2b\/ssr": "\^)[^"]+/, "$10.1.0")],
      ["bun.lock", (content) => content.replace(/("name": "@k2b\/ssr",\s+"version": ")[^"]+/, "$10.1.0")],
    ];
    const start = repository.commit("a", { ".changeset/a.md": entry({ "@k2b/ssr": "patch" }, text) });
    for (const [file, edit] of cases) {
      const base = edited(file, edit);
      expect(await findings(base, "merge_group")).toEqual([`${file} ${stale}`]);
      repository.git("reset", "--quiet", "--hard", start);
    }
  });

  test("the commit names in a changelog do not matter", async () => {
    repository.commit("a", { ".changeset/a.md": entry({ "@k2b/ssr": "patch" }) });
    const base = edited("packages/ui/CHANGELOG.md", (content) =>
      content.replace(/^(- Updated dependencies) \[[0-9a-f]{7}\]$/m, "$1 [0123abc]"),
    );
    expect(await findings(base)).toEqual([]);
  });

  test("a version edited by hand is no release", async () => {
    const version = repository.versions()["@k2b/ui"] ?? "";
    const manifest = repository.git("show", "HEAD:packages/ui/package.json").replace(`"version": "${version}"`, '"version": "9.0.0"');
    const base = repository.git("rev-parse", "HEAD");
    repository.commit("edit", { "packages/ui/package.json": manifest, "packages/ui/src/index.ts": "" });
    const found = await findings(base);
    expect(found[0]).toStartWith(`@k2b/ui is 9.0.0, but the entries on the base branch give ${version}.`);
    expect(found).toContain("packages/ui/src/index.ts does not belong into a release. Versions change only through scripts/release.ts.");
  });
});

test("every kind of path has one owner", () => {
  const units = releaseUnits();
  const owner = (file: string) => {
    const item = requirement(file, units, workspacePackages());
    return item && (item.owner ?? "any entry");
  };
  const paths = {
    "packages/ssr/src/index.ts": "@k2b/ssr",
    "packages/ssr/package.json": "@k2b/ssr",
    "packages/ui/skills/k2b-ui/SKILL.md": "@k2b/ui",
    "apps/cloud/services/mail/src/index.ts": product,
    "apps/cloud/services/mail/src/scripts/testing.ts": product,
    "apps/cloud/services/mail/package.json": "any entry",
    "apps/cloud/services/gateway/src/config.ts": product,
    "apps/cloud/cli/src/index.ts": product,
    "apps/speedtest/src/index.ts": product,
    "apps/notes/src/main.tsx": product,
    // nobody releases the tools site yet
    "apps/tools/src/site.ts": undefined,
    "apps/tools/package.json": undefined,
    // nobody releases the photo editor yet
    "packages/luma/src/render.ts": undefined,
    "packages/luma/package.json": undefined,
    "skills/cloud-cli/SKILL.md": product,
    "skills/cloud-ui/SKILL.md": "any entry",
    // only for work on this repository
    "skills/verify-cloud/SKILL.md": undefined,
    "skills/verify-cloud/steps/mail.ts": undefined,
    "apps/cloud/docs/docs/en/operations/configuration.md": "any entry",
    "apps/cloud/deploy/compose.prod.yml": "any entry",
    "apps/cloud/deploy/seccomp.json": "any entry",
    "apps/cloud/Dockerfile": "any entry",
    "bun.lock": "any entry",
    "patches/hucre@1.1.0.patch": "any entry",
    "apps/cloud/compose.dev.yml": undefined,
    "apps/cloud/Dockerfile.dev": undefined,
    "scripts/fixtures/compose.test-s3.yml": undefined,
    "factory.json": undefined,
    "tests/rail.test.ts": undefined,
    "packages/ui/test/select.entry.tsx": undefined,
    "apps/cloud/services/mail/scripts/test-integration.ts": undefined,
    "apps/cloud/services/assistant/scripts/test.ts": undefined,
    "packages/ui/CHANGELOG.md": undefined,
  };
  expect(Object.fromEntries(Object.keys(paths).map((file) => [file, owner(file)]))).toEqual(paths);
});

test("nothing that is released contains a workspace that nobody releases yet", () => {
  const manifest = (dir: string) => JSON.parse(readFileSync(join(workspaceRoot, dir, "package.json"), "utf8"));
  for (const dir of unreleasedWorkspaces) {
    const { name, private: isPrivate } = manifest(dir);
    expect(isPrivate, dir).toBe(true);
    expect(releaseUnits().map((unit) => unit.dir)).not.toContain(dir);
    expect(releaseImages().filter(({ dockerfile }) => dockerfile.startsWith(`${dir}/`))).toEqual([]);
    const users = workspaceManifests().filter((other) => {
      const { dependencies, devDependencies, peerDependencies, optionalDependencies } = manifest(other);
      return name in { ...dependencies, ...devDependencies, ...peerDependencies, ...optionalDependencies };
    });
    expect(users.filter((other) => !unreleasedWorkspaces.includes(other))).toEqual([]);
  }
});

test("an entry names a released package with a bump that fits its version", () => {
  const units = [
    { name: "@k2b/ui", dir: "packages/ui", version: "0.76.0", tagPrefix: "npm-ui-v" },
    { name: "@k2b/ssr", dir: "packages/ssr", version: "1.2.0", tagPrefix: "npm-ssr-v" },
  ];
  const found = (releases: Record<string, string>, text?: string) => entryFindings(parseEntry("a.md", entry(releases, text)), units);
  expect(found({ "@k2b/ui": "minor" }, "**Breaking:** `Select` drops `items`.")).toEqual([]);
  expect(found({ "@k2b/ssr": "major" })).toEqual([]);
  expect(found({ "@k2b/ui": "major" })).toEqual([
    'a.md: major would release @k2b/ui 1.0.0. Below 1.0, write minor and start the text with "**Breaking:**"; the maintainer must approve it.',
  ]);
  expect(found({ "@k2b/ui": "patch" }, "**Breaking:** Removes `Select`.")).toEqual([
    "a.md: a breaking change needs minor for @k2b/ui, not patch.",
  ]);
  expect(found({ "@k2b/ui": "none" })).toEqual(['a.md: "none" is no bump for @k2b/ui; write patch or minor.']);
  expect(found({ "@k2b/cloud-app-mail": "patch" })).toEqual([
    "a.md names @k2b/cloud-app-mail, which has no version of its own. Name @k2b/cloud-product for everything that ships with Cloud.",
  ]);
});
