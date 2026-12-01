import { expect, test } from "bun:test";
import { hiddenGateImports } from "./integration-discovery";

test("a gate imported by its full path is found; a relative path the runner misses is reported with its line", () => {
  expect(hiddenGateImports('import { testFor } from "../../scripts/fixtures/test-infra";')).toEqual([]);
  expect(hiddenGateImports('const { testFor } = await import("./scripts/fixtures/test-infra.ts");')).toEqual([]);
  expect(hiddenGateImports('import { expect } from "bun:test";\nimport { testFor } from "./test-infra";')).toEqual([2]);
  expect(hiddenGateImports('const gate = await import("../fixtures/test-infra.ts");')).toEqual([1]);
  // other modules whose names merely end alike stay out
  expect(hiddenGateImports('import { applyTestRuntimeEnv } from "./test-infra-env";')).toEqual([]);
});
