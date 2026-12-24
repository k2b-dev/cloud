import { expect, test } from "bun:test";
import { checkSource } from "./filegate-facade";

const file = "apps/cloud/services/filesv2/src/service/other.ts";

test.each([
  'import { Filegate } from "@k2b/filegate";',
  'import { RootClient } from "@k2b/filegate/client";',
  'import { Filegate as SDK } from "@k2b/filegate";',
  'import SDK from "@k2b/filegate";',
  'import * as SDK from "@k2b/filegate";',
  'import "@k2b/filegate";',
  'export { Filegate } from "@k2b/filegate";',
  'export { Filegate as SDK } from "@k2b/filegate/client";',
  'export * from "@k2b/filegate";',
  'export * as SDK from "@k2b/filegate";',
  'const sdk = import("@k2b/filegate");',
  "const sdk = import(`@k2b/filegate/client`);",
  'const sdk = require("@k2b/filegate");',
  'import sdk = require("@k2b/filegate");',
])("rejects SDK value access: %s", (source) => {
  const findings = checkSource(file, source);
  expect(findings).toHaveLength(1);
  expect(findings[0]?.message).toContain("filegate-facade.ts");
  expect(findings[0]?.message).toContain("apps/cloud/docs/docs/en/operations/files-history.md");
});
test.each([
  'import type { Filegate, RootClient } from "@k2b/filegate";',
  'import { type Filegate, type RootClient, FilegateError as StorageError } from "@k2b/filegate/client";',
  'import { FilegateError } from "@k2b/filegate";',
  'import * as helpers from "@k2b/filegate/utils";',
  'export type { Filegate } from "@k2b/filegate";',
  'export { type Filegate, FilegateError } from "@k2b/filegate";',
  'type Client = import("@k2b/filegate").Filegate;',
])("allows types, errors, and browser helpers: %s", (source) => expect(checkSource(file, source)).toEqual([]));
test.each([
  "apps/cloud/services/filesv2/src/service/filegate-facade.ts",
  "apps/cloud/services/filesv2/src/service/facade.test.ts",
  "apps/cloud/services/filesv2/test/fixture.ts",
  "apps/cloud/services/filesv2/src/files.browser-harness.tsx",
  "apps/cloud/services/filesv2/src/files.browser-suite.ts",
  "apps/cloud/services/other/src/service.ts",
])("exempts %s", (path) => expect(checkSource(path, 'import { Filegate } from "@k2b/filegate";')).toEqual([]));
