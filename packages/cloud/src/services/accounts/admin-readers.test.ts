import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

test("administrator readers use the account field, never directory groups or the legacy column", async () => {
  const root = fileURLToPath(new URL("../../../../../", import.meta.url));
  const violations: string[] = [];
  for await (const path of new Bun.Glob("packages/*/{src,bench}/**/*.{ts,tsx}").scan(root)) {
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
