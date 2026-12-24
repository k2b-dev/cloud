import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exampleFiles } from "../../apps/cloud/docs/src/ui/demo-sections/charts/examples/files";
import { exampleRegistrySource } from "../../apps/cloud/docs/src/ui/demo-sections/charts/examples/generate";
import { showcaseFiles, showcaseIndexSource } from "../../apps/cloud/docs/src/ui/showcase/components/generate";
import { partSlug } from "../../apps/cloud/docs/src/ui/showcase/slug";
import type { Finding, Rule } from "./rule";

/** Each folder of example files with the list its `generate.ts` writes beside them. */
const registries = [
  {
    folder: "apps/cloud/docs/src/ui/demo-sections/charts/examples",
    target: "registry.generated.ts",
    expected: (folder: string) => exampleRegistrySource(exampleFiles(folder)),
  },
  {
    folder: "apps/cloud/docs/src/ui/showcase/components",
    target: "index.ts",
    expected: (folder: string) => showcaseIndexSource(showcaseFiles(folder)),
  },
];
const imported = (source: string) => [...source.matchAll(/from "\.\/([^"]+)"/g)].map((match) => match[1]!);

const topics = "apps/cloud/docs/src/ui/topics";
const examples = "apps/cloud/docs/src/ui/showcase/components";

/** A component with a table of props has a page of its own, and that page is its running example. */
const withoutExample = (root: string): Finding[] => {
  const folder = join(root, topics);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((file) => file.endsWith(".md"))
    .flatMap((file) =>
      readFileSync(join(folder, file), "utf8")
        .split(/^### /m)
        .slice(1)
        .filter((part) => /^<Props of=/m.test(part))
        .map((part) => part.slice(0, part.indexOf("\n")).trim())
        .filter((name) => !existsSync(join(root, examples, `${partSlug(name)}.tsx`)))
        .map((name) => ({
          file: join(folder, file),
          message: `${name} has no example. Add ${examples}/${partSlug(name)}.tsx; the README beside it shows how.`,
        })),
    );
};

/**
 * The committed lists of the UI showcase name exactly the example files next to them. Fibel regenerates them on every
 * start, so a stale committed copy turns into an uncommitted change in every checkout that runs the docs. Every component
 * a topic documents has an example file.
 */
export const rule: Rule = {
  name: "showcase-registry",
  description: "Every documented component has a showcase example, and the lists of examples are current (--fix writes them)",
  run: async ({ workspaceRoot, fix }) => [
    ...withoutExample(workspaceRoot),
    ...registries.flatMap((registry): Finding[] => {
      const folder = join(workspaceRoot, registry.folder);
      const target = join(folder, registry.target);
      if (!existsSync(folder)) return [{ file: folder, message: "missing showcase example folder" }];
      const expected = registry.expected(folder);
      const current = existsSync(target) ? readFileSync(target, "utf8") : "";
      if (current === expected) return [];
      if (fix) {
        writeFileSync(target, expected);
        return [];
      }
      const missing = imported(expected).filter((name) => !imported(current).includes(name));
      const extra = imported(current).filter((name) => !imported(expected).includes(name));
      const difference = [
        ...(missing.length ? [`misses ${missing.join(", ")}`] : []),
        ...(extra.length ? [`lists ${extra.join(", ")}, which no example file provides`] : []),
      ];
      return [
        {
          file: target,
          message: `${registry.target} is not what its example files generate${difference.length ? ` (${difference.join("; ")})` : ""}. Run \`bun ${registry.folder}/generate.ts\` and commit the result.`,
        },
      ];
    }),
  ],
};
