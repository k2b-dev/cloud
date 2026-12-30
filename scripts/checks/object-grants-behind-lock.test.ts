import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { grantReads, rule } from "./object-grants-behind-lock";

test("finds every way to take the grants out of a declaration", () => {
  const { lines } = grantReads(
    "example.ts",
    [
      "await declaration.grants?.write(tx, object, grant);",
      'const own = declaration["grants"];',
      "const { levels, grants } = declaration;",
      "const { grants: own } = declaration;",
      "const run = ({ grants }: ObjectServiceAccountsDeclaration) => grants;",
    ].join("\n"),
  );
  expect(lines).toEqual([1, 2, 3, 4, 5]);
});

test("a declaration, a type and a variable with this name are no read", () => {
  const { lines } = grantReads(
    "example.ts",
    ["type Declaration = { grants?: Grants };", "const declaration = { levels, grants };", "for (const grant of grants) use(grant);"].join(
      "\n",
    ),
  );
  expect(lines).toEqual([]);
});

test("only the file with the lock may read them, and it has to stay the reader", async () => {
  const root = await mkdtemp(join(tmpdir(), "cloud-object-grants-"));
  try {
    const reader = "packages/cloud/src/services/object-service-account-grants.ts";
    const text = "export const take = (declaration: ObjectServiceAccountsDeclaration) => declaration.grants;\n";
    const write = async (path: string, source = text) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), source);
    };
    await write("packages/cloud/src/services/other.test.ts");
    // Grants of something else.
    await write("packages/cloud/src/ai/agents/share.ts", "export const take = (input: { grants: string[] }) => input.grants;\n");
    await write("apps/cloud/services/core/src/api/other.ts");
    const found = async () => (await rule.run({ workspaceRoot: root })).map(({ file, line }) => `${relative(root, file)}:${line ?? ""}`);
    expect(await found()).toEqual(["apps/cloud/services/core/src/api/other.ts:1", `${reader}:`]);
    await write(reader);
    expect(await found()).toEqual(["apps/cloud/services/core/src/api/other.ts:1"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
