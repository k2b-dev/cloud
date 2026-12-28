import { describe, expect, test } from "bun:test";
import { releasedAppIds, appIds as workspaceAppIds } from "../../../../scripts/workspace";

const root = new URL("../../../../", import.meta.url);
const requirementPages = [
  "deployment-requirements",
  "deployment-infrastructure",
  "deployment-services",
  "deployment-readiness",
  "deployment-upgrades",
];
const requirementSources = await Promise.all(
  requirementPages.map((page) => Bun.file(new URL(`apps/cloud/docs/docs/en/operations/${page}.md`, root)).text()),
);
const requirements = requirementSources.join("\n");
const appIds = [...requirements.matchAll(/^\|[^\n]*?\(`([a-z0-9-]+)`\) \|/gm)].map((match) => match[1]!);

/** Services start only with `--profile unreleased` until their release; they get no public row or catalog page before it. */
const unreleasedAppIds = (source: string): string[] =>
  [...source.matchAll(/^  (app-[a-z0-9-]+):\n((?: {4}.*\n)*)/gm)]
    .filter((match) => /^ {4}profiles: \["unreleased"\]$/m.test(match[2]!))
    .map((match) => match[1]!.replace(/^app-/, ""));
const released = releasedAppIds();
const unreleased = [
  ...unreleasedAppIds(await Bun.file(new URL("apps/cloud/deploy/compose.prod.yml", root)).text()),
  // Part of no release at all, so the production file does not name them either.
  ...workspaceAppIds().filter((id) => !released.includes(id)),
];

const composeAppIds = async (file: string): Promise<string[]> => {
  const source = await Bun.file(new URL(file, root)).text();
  return [...source.matchAll(/^  (gateway|app-[a-z0-9-]+):$/gm)]
    .map((match) => match[1]!.replace(/^app-/, ""))
    .filter((id) => !unreleased.includes(id))
    .sort();
};

describe("deployment requirements coverage", () => {
  test("documents every development service exactly once and covers production", async () => {
    expect(new Set(appIds).size).toBe(appIds.length);
    expect([...appIds].sort()).toEqual(await composeAppIds("apps/cloud/compose.dev.yml"));
    for (const appId of await composeAppIds("apps/cloud/deploy/compose.prod.yml")) expect(appIds).toContain(appId);
  });

  test("every application catalog page can reach the canonical requirements", async () => {
    for (const page of requirementPages.slice(1)) {
      expect(requirementSources[0]).toContain(`](/en/docs/operations/${page}#`);
    }
    const catalog = new URL("apps/cloud/docs/apps-content/en/", root);
    const pages: string[] = [];
    for await (const filename of new Bun.Glob("*.md").scan(catalog.pathname)) {
      if (filename === "index.md") continue;
      const source = await Bun.file(new URL(filename, catalog)).text();
      if (filename === "cloud-login.md") {
        expect(source).toContain("section: Companion apps");
        expect(source).toContain("(/en/docs/operations/cloud-login)");
        continue;
      }
      pages.push(filename.replace(/\.md$/, ""));
      expect(source).toContain("(/en/docs/operations/deployment-requirements)");
    }
    expect(pages.sort()).toEqual(appIds.filter((id) => id !== "gateway").sort());
  });
});
