import { expect, test } from "bun:test";
import { accountIdFromPath } from "./account-id";

test("only a UUID reaches the lookup", () => {
  expect(accountIdFromPath("0b2f5c7e-0000-4000-8000-0000000000bb")).toBe("0b2f5c7e-0000-4000-8000-0000000000bb");
  expect(accountIdFromPath("-".repeat(36))).toBeNull();
  expect(accountIdFromPath("not-an-id")).toBeNull();
  expect(accountIdFromPath(undefined)).toBeNull();
});
