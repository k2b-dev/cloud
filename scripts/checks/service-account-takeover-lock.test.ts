import { expect, test } from "bun:test";
import { TAKEOVER, takeoverLockUses } from "./service-account-takeover-lock";

const from = '"./object-service-account-grants"';
const lines = (file: string, source: string) => takeoverLockUses(file, source).map((finding) => finding.line);

test.each([
  ["a direct import", `import { objectForTakeover } from ${from};`],
  ["another name", `import { objectForTakeover as lock } from ${from};`],
  ["a re-export", `export { objectForTakeover } from ${from};`],
  ["a re-export under another name", `export { objectForTakeover as lock } from ${from};`],
  ["a re-export of everything", `export * from ${from};`],
  ["a re-export as one name", `export * as grants from ${from};`],
  ["an import of everything", `import * as grants from ${from};`],
  ["a dynamic import", `const grants = await import(${from});`],
  ["a require", `const grants = require(${from});`],
  ["an access by its name", 'grants["objectForTakeover"](object);'],
])("a second user is found: %s", (_, source) => {
  const file = "packages/cloud/src/services/other.ts";
  expect(new Set(lines(file, `\n${source}`))).toEqual(new Set([2]));
  expect(takeoverLockUses(file, source)[0]!.message).toContain("Use `lock()`");
});

test("the takeover uses it, and does not pass it on", () => {
  const imported = `import { type ManagedServiceAccountObject, objectForTakeover } from ${from};\n`;
  expect(lines(TAKEOVER, `${imported}const object = objectForTakeover({ id, ref });`)).toEqual([]);
  for (const passedOn of [
    "export { objectForTakeover };",
    "export const lock = objectForTakeover;",
    `export * from ${from};`,
    "run(objectForTakeover);",
  ])
    expect(lines(TAKEOVER, imported + passedOn), passedOn).toEqual([2]);
});

test("every other use of the file is free", () => {
  const source = `import { type ManagedObject, objectServiceAccountType } from ${from};\nexport type { ManagedObject } from ${from};`;
  expect(lines("packages/cloud/src/services/other.ts", source)).toEqual([]);
});
