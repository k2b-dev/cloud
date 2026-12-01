import { expect, test } from "bun:test";
import * as reach from "./reach";

// Cross-Space reads trust the ids because only `listReachableSpaceIds` marks them, right after reading them with the
// subject's own grants. A second export that marks ids (for a test or a list read elsewhere) would let unchecked ids pass.
test("the reach module marks ids only where it reads them", () => {
  expect(Object.keys(reach).sort()).toEqual(["listReachableSpaceIds", "reachableIdsForSql", "readReachableSpaceIds"]);
});
