import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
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

test("the check job says which branch a change goes to, and has the history for every branch but main", () => {
  const { jobs } = z
    .object({
      jobs: z.object({
        check: z.object({
          steps: z.array(
            z.object({
              uses: z.string().optional(),
              with: z.record(z.string(), z.unknown()).optional(),
              env: z.record(z.string(), z.string()).optional(),
              run: z.string().optional(),
            }),
          ),
        }),
      }),
    })
    .parse(Bun.YAML.parse(readFileSync(join(workspaceRoot, ".github/workflows/ci.yml"), "utf8")));
  const step = jobs.check.steps.find(({ run }) => run?.includes("scripts/check-changeset.ts"));
  expect(step?.run).toEndWith(' --target "$TARGET"');
  expect(step?.env?.TARGET).toBe("${{ github.base_ref || github.event.merge_group.base_ref }}");
  const main =
    "github.base_ref == 'main' || github.event.merge_group.base_ref == 'refs/heads/main' || github.event_name == 'workflow_dispatch'";
  const checkout = jobs.check.steps.find(({ uses }) => uses?.startsWith("actions/checkout@"));
  expect(checkout?.with?.["fetch-depth"]).toBe(`\${{ (${main}) && '2' || '0' }}`);
  // Without it, a line downloads the contents of every old file and can run into the time limit of the job.
  expect(checkout?.with?.filter).toBe("blob:none");
});

describe("a pull request to a line", () => {
  const target = "line/next";
  const inUi = "packages/ui/src/index.ts";
  const text = (...lines: string[]) => `${lines.join("\n\n\n\n")}\n`;
  /**
   * A line with an unreleased change of its own that began before a release of main. Since then, main released
   * `@k2b/ui`, changed it once more and removed the entry that the line still has.
   */
  const start = () => {
    repository.commit("ui", { [inUi]: text("first", "second", "third"), ".changeset/ui.md": entry({ "@k2b/ui": "patch" }) });
    repository.git("branch", target);
    writeRelease(repository.root);
    repository.commit("release");
    repository.commit("editor", { "packages/editor/src/a.ts": "", ".changeset/editor.md": entry({ "@k2b/editor": "patch" }) });
    repository.commit("more ui", { [inUi]: text("first", "second", "main"), ".changeset/more.md": entry({ "@k2b/ui": "patch" }) });
    repository.git("update-ref", "refs/remotes/origin/main", "main");
    repository.git("checkout", "--quiet", target);
    repository.commit("line", { [inUi]: text("line", "second", "third"), ".changeset/line.md": entry({ "@k2b/ui": "minor" }) });
    repository.git("checkout", "--quiet", "-b", "topic");
  };
  const bringMain = () => repository.git("merge", "--quiet", "--no-ff", "--message", "bring main", "main");
  /** Merges the topic into the line, as GitHub does for the pull request and for the queue, and checks the result. */
  const land = async (options: { event?: string; target?: string } = {}) => {
    repository.git("checkout", "--quiet", target);
    repository.git("merge", "--quiet", "--no-ff", "--message", "land", "topic");
    return checkChangesets({ root: repository.root, base: "HEAD^1", target, ...options });
  };
  const read = (file: string) => readFileSync(join(repository.root, file), "utf8");
  const versionOf = (name: string, commit: string) => JSON.parse(repository.git("show", `${commit}:packages/${name}/package.json`)).version;
  const setVersion = (name: string, version: string) =>
    read(`packages/${name}/package.json`).replace(/("version": ")[^"]+/, (_, before) => `${before}${version}`);

  test("may bring main along with a release, on the pull request and in the queue", async () => {
    start();
    bringMain();
    const before = repository.git("rev-parse", target);
    const { release, findings, notes, next } = await land();
    expect({ release, findings, notes }).toEqual({ release: false, findings: [], notes: [] });
    // The next release of main would hold the change of the line on top of the version that main has now.
    expect(next.find(({ name }) => name === "@k2b/ui")?.version).toBe(bumped(versionOf("ui", "main"), "minor"));
    expect(versionOf("ui", "main")).not.toBe(versionOf("ui", before));
    const queued = { root: repository.root, base: "HEAD^1", event: "merge_group" };
    expect((await checkChangesets({ ...queued, target: `refs/heads/${target}` })).findings).toEqual([]);
    // The same pull request to main would be a release made by hand.
    expect((await checkChangesets({ ...queued, target: "refs/heads/main" })).findings).not.toEqual([]);
  });

  test("a version changed by hand is refused, with and without main", async () => {
    for (const main of [false, true]) {
      start();
      if (main) bringMain();
      const right = versionOf("ui", main ? "main" : target);
      repository.commit("by hand", { "packages/ui/package.json": setVersion("ui", "9.0.0") });
      const refused = `@k2b/ui is 9.0.0, but ${right} on main. Only main releases; take the version and the changelog from there.`;
      expect((await land()).findings).toEqual(expect.arrayContaining([refused]));
      expect((await checkChangesets({ root: repository.root, base: "HEAD^1", event: "merge_group", target })).findings).toEqual([refused]);
      repository.remove();
      repository = releaseRepository();
    }
  });

  test("the version of main without the commit of main is refused", async () => {
    start();
    repository.commit("by hand", {
      "packages/ui/package.json": setVersion("ui", versionOf("ui", "main")),
      "packages/ui/CHANGELOG.md": repository.git("show", "main:packages/ui/CHANGELOG.md"),
    });
    expect((await land({ event: "merge_group" })).findings).toEqual([
      expect.stringContaining(`@k2b/ui is ${versionOf("ui", "main")}, but ${versionOf("ui", target + "^1")} on main.`),
    ]);
  });

  test("a line cannot release, not even with the release script", async () => {
    start();
    writeRelease(repository.root);
    repository.commit("release on the line");
    const { release, findings } = await land({ event: "merge_group" });
    expect(release).toBeFalse();
    expect(findings).toContainEqual(expect.stringMatching(/^@k2b\/ui is .* on main\. Only main releases;/));
  });

  test("main without its release is refused: an old version, or another changelog", async () => {
    start();
    const old = read("packages/ui/package.json");
    bringMain();
    const right = read("packages/ui/package.json");
    repository.commit("old version", { "packages/ui/package.json": old });
    expect((await land({ event: "merge_group" })).findings).toContainEqual(expect.stringMatching(/^@k2b\/ui is .* on main\./));
    repository.git("reset", "--quiet", "--hard", "HEAD^1");
    repository.git("checkout", "--quiet", "topic");
    const changelog = `${read("packages/ui/CHANGELOG.md")}\nBy hand.\n`;
    repository.commit("changelog", { "packages/ui/package.json": right, "packages/ui/CHANGELOG.md": changelog });
    expect((await land({ event: "merge_group" })).findings).toEqual([
      `packages/ui/CHANGELOG.md is not the one that main has for @k2b/ui ${versionOf("ui", "main")}. Take it from there.`,
    ]);
  });

  test("a change beside main needs an entry like any other", async () => {
    start();
    bringMain();
    repository.commit("own change", { "packages/ssr/src/own.ts": "" });
    const { findings } = await land();
    expect(findings).toHaveLength(1);
    expect(findings[0]).toStartWith("packages/ssr/src/own.ts changed, but no entry of this pull request names @k2b/ssr.");
  });

  test("a solved conflict needs no entry", async () => {
    start();
    repository.git("checkout", "--quiet", "main");
    repository.commit("conflict", { [inUi]: text("main", "second", "main") });
    repository.git("update-ref", "refs/remotes/origin/main", "main");
    repository.git("checkout", "--quiet", "topic");
    expect(bringMain).toThrow("CONFLICT");
    repository.commit("bring main", { [inUi]: text("line and main", "second", "main") });
    expect((await land()).findings).toEqual([]);
  });

  test("behind main in the queue, only its own commits count", async () => {
    start();
    repository.git("branch", "behind");
    bringMain();
    expect((await land({ event: "merge_group" })).findings).toEqual([]);
    repository.git("checkout", "--quiet", "behind");
    repository.commit("one", { "packages/ssr/src/one.ts": "" });
    repository.commit("two", { "packages/ssr/src/two.ts": "" });
    repository.git("branch", "--force", "topic", "behind");
    const { findings } = await land();
    expect(findings).toHaveLength(1);
    expect(findings[0]).toStartWith("packages/ssr/src/one.ts and 1 more changed, but no entry of this pull request names @k2b/ssr.");
    expect((await checkChangesets({ root: repository.root, base: "HEAD^1", target, event: "merge_group" })).findings).toEqual([]);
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
