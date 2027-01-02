import { expect, test } from "bun:test";
import type { ServiceAccountOwner } from "../contracts/shared";
import { actsForPersonId } from "./service-account-facts";

test("only an account that uses the rights of its owner acts for a person", () => {
  const anna: ServiceAccountOwner = { kind: "person", userId: "11111111-1111-4111-8111-111111111111" };
  const base: ServiceAccountOwner = { kind: "resource", ref: { type: "grids.base", id: "1" } };
  expect(actsForPersonId({ owner: anna, access: "owner" })).toBe(anna.userId);
  expect(actsForPersonId({ owner: anna, access: "own" })).toBeNull();
  expect(actsForPersonId({ owner: base, access: "own" })).toBeNull();
  expect(actsForPersonId({ owner: { kind: "organization" }, access: "own" })).toBeNull();
  expect(actsForPersonId({ owner: undefined, access: undefined })).toBeNull();
});
