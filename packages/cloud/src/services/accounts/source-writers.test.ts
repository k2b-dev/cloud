import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { packageDir, packageIds } from "../../../../../scripts/workspace";

const glob = new Bun.Glob("src/**/*.{ts,tsx}");
const packageSources = (root: string) =>
  packageIds().flatMap((id) => [...glob.scanSync(`${root}/${packageDir(id)}`)].map((file) => `${packageDir(id)}/${file}`));

test("runtime account writers use source; provider is a compatibility read column", async () => {
  const root = fileURLToPath(new URL("../../../../../", import.meta.url));
  const violations: string[] = [];
  for (const path of packageSources(root)) {
    if (/\.(?:test|integration|browser|behavior)\.|(?:test-)?fixture/.test(path)) continue;
    const source = await Bun.file(`${root}/${path}`).text();
    if (
      /INSERT\s+INTO\s+auth\.(?:users|groups)\s*\([^)]*\bprovider\b/i.test(source) ||
      /UPDATE\s+auth\.(?:users|groups)\s+(?:\w+\s+)?SET\b(?:(?!\bWHERE\b|\bRETURNING\b|[;`]).)*\bprovider\s*=/is.test(source)
    )
      violations.push(path);
  }
  expect(violations).toEqual([]);
});

test("foreign administrator reports have one claim writer", async () => {
  const root = fileURLToPath(new URL("../../../../../", import.meta.url));
  const violations: string[] = [];
  for (const path of packageSources(root)) {
    if (/\.(?:test|integration|browser|behavior)\.|(?:test-)?fixture|\/migrate\//.test(path)) continue;
    const source = await Bun.file(`${root}/${path}`).text();
    if (/\badmin_claim\s*=/i.test(source) && !path.endsWith("/accounts/source-admins.ts")) violations.push(path);
  }
  expect(violations).toEqual([]);
});
