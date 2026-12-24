import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { packageDir, packageIds } from "../../../../../scripts/workspace";

test("administrator readers use the account field, never directory groups or the legacy column", async () => {
  const root = fileURLToPath(new URL("../../../../../", import.meta.url));
  const violations: string[] = [];
  const glob = new Bun.Glob("{src,bench}/**/*.{ts,tsx}");
  for (const path of packageIds().flatMap((id) =>
    [...glob.scanSync(`${root}/${packageDir(id)}`)].map((file) => `${packageDir(id)}/${file}`),
  )) {
    if (/\.(?:test|integration|browser|behavior)\.|(?:test-)?fixture|\/migrate\//.test(path)) continue;
    const source = await Bun.file(`${root}/${path}`).text();
    // The setting remains registered, and its API explicitly refuses legacy writes.
    if (!/\/(?:core-settings|admin-core-settings|settings-ops)\.ts$/.test(path) && /freeipa\.groups\.admin|groupsAdmin/.test(source))
      violations.push(path);
    if (/\b(?:u|users|row)\.admin\b/.test(source) || /SELECT\s+(?:(?:provider|profile|uid|id|mail)\s*,\s*)*admin\b/i.test(source))
      violations.push(path);
  }
  expect(violations).toEqual([]);
});
