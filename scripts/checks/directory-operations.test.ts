import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASELINE, directoryWrites, rule } from "./directory-operations";

test("finds RPC client calls and the password change endpoint, not reads", () => {
  const source = [
    'await freeipa.client.call({ method: "user_mod" });',
    'await freeipa.client.read({ method: "user_show" });',
    "await fetch(`${base}/ipa/session/change_password`);",
    "const call = directory.call;",
  ].join("\n");
  expect(directoryWrites(source)).toEqual([1, 3]);
});

test("finds the ways around the client's call: re-exports, the transport, destructuring and imports", () => {
  const ways = [
    // a re-export next to the client
    'export { call as rpc } from "./client";',
    'export * from "./client";',
    // the transport, which posts to any endpoint
    "await withFreeIpaResponse(`${baseUrl(url)}/ipa/session/json`, init, consume);",
    // destructuring
    "const { call } = freeipa.client;",
    "const { client: { call: rpc } } = freeipa;",
    // imports of the client module
    'import { baseUrl, call } from "../../server/services/freeipa/client";',
    'import * as rpc from "../../server/services/freeipa/client";',
    'await freeipa.client["call"](request);',
    "await freeipa.client?.call(request);",
    // an alias or a parameter, as a refactor makes them
    "const c = freeipa.client;\nawait c.call(request);",
    "type FreeIpaClient = typeof freeipa.client;\nconst send = (ipa: FreeIpaClient) => ipa.call(request);",
    'const send = (ipa: typeof import("../../server/services/freeipa/client")) => ipa.call(request);',
    "const { client } = freeipa;",
  ];
  for (const way of ways) expect([way, directoryWrites(way).length > 0]).toEqual([way, true]);
  // The transport's own definition and type-only imports are no access.
  expect(directoryWrites("export const withFreeIpaResponse = async () => {};")).toEqual([]);
  expect(directoryWrites('import type { IpaRpcResponse } from "../../server/services/freeipa/client";')).toEqual([]);
  expect(directoryWrites("await freeipa.client.read(request);\nconst url = freeipa.client?.baseUrl(host);")).toEqual([]);
});

test("in the helper, only its imports and the two functions that send its requests reach the directory", () => {
  const helper = "packages/cloud/src/services/account-source/operations.ts";
  const source = [
    'import { withFreeIpaResponse } from "../../server/services/freeipa/transport";',
    "export const directoryOperation = () => {",
    "  return freeipa.client.call(request);",
    "};",
    "export const ownerPasswordChange = async () => {",
    "  return withFreeIpaResponse(url, init, consume);",
    "};",
    "export const listSourceOperations = async () => freeipa.client.call(request);",
  ].join("\n");
  expect(directoryWrites(source, helper)).toEqual([8]);
  expect(directoryWrites(source)).toEqual([1, 3, 6, 8]);
});

test("allows the baseline, reports growth and stale entries, ignores the helper, the client and tests, and --fix only lowers", async () => {
  const root = await mkdtemp(join(tmpdir(), "directory-operations-"));
  try {
    for (const dir of [
      "packages/cloud/src/services/account-source",
      "packages/cloud/src/server/services/freeipa",
      "packages/core/src",
      "scripts/checks",
    ])
      await mkdir(join(root, dir), { recursive: true });
    const write = "await freeipa.client.call({});\n";
    await writeFile(
      join(root, "packages/cloud/src/services/account-source/operations.ts"),
      `export const directoryOperation = () => {\n  ${write}};\n`,
    );
    await writeFile(join(root, "packages/cloud/src/server/services/freeipa/client.ts"), write);
    // Next to the client is no exception: a re-export there is found too.
    await writeFile(join(root, "packages/cloud/src/server/services/freeipa/rpc.ts"), 'export { call } from "./client";\n');
    await writeFile(join(root, "packages/cloud/src/services/ipa.test.ts"), write);
    await writeFile(join(root, "packages/cloud/src/services/new.ts"), `const a = 1;\n${write}`);
    await writeFile(join(root, "packages/core/src/old.ts"), write);
    await writeFile(join(root, BASELINE), "# header\n2 packages/core/src/old.ts\n");
    const run = (fix: boolean) => rule.run({ workspaceRoot: root, fix, flags: new Set() });

    const found = async (fix: boolean) =>
      (await run(fix)).map((finding) => [finding.file, finding.line]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(await found(false)).toEqual([
      ["packages/cloud/src/server/services/freeipa/rpc.ts", 1],
      ["packages/cloud/src/services/new.ts", 2],
      ["packages/core/src/old.ts", undefined],
    ]);

    expect((await found(true)).map(([file]) => file)).toEqual([
      "packages/cloud/src/server/services/freeipa/rpc.ts",
      "packages/cloud/src/services/new.ts",
    ]);
    const baseline = await readFile(join(root, BASELINE), "utf8");
    expect(baseline).toContain("\n1 packages/core/src/old.ts\n");
    expect(baseline).not.toContain("new.ts");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
