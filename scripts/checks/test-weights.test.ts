import { expect, test } from "bun:test";
import { unweighted } from "./test-weights";

test("an integration suite without a measured weight is named; a weighted one, even at 0 s, is not", () => {
  expect(
    unweighted(["@k2b/cloud a.integration.test.ts", "@k2b/cloud b.integration.test.ts"], { "@k2b/cloud a.integration.test.ts": 0 }),
  ).toEqual(["@k2b/cloud b.integration.test.ts"]);
});
