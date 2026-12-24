import { expect, test } from "bun:test";
import { resolve } from "node:path";

test("retained Mail helpers load without rule adapters", async () => {
  const bundle = await Bun.build({
    entrypoints: ["template-rendering.ts", "command-message-state.ts"].map((name) => resolve(import.meta.dir, name)),
    target: "bun",
    packages: "external",
    plugins: [
      {
        name: "no-mail-rule-adapters",
        setup(build) {
          build.onResolve({ filter: /(?:workflows\/|service\/workflow-|\.\/workflow-|automation-effect-state)/ }, ({ importer, path }) => {
            if (importer.includes("/services/mail/src/"))
              throw new Error(`Retained Mail helper loads a rule adapter: ${importer} -> ${path}`);
          });
        },
      },
    ],
  });
  expect(bundle.logs.filter((log) => log.level === "error")).toEqual([]);
  expect(bundle.success).toBe(true);
});
