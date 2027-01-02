import { expect, test } from "bun:test";
import type { ServiceAccountOwner } from "../contracts/shared";
import { accessMessages } from "./messages";
import { actsForPersonId } from "./service-account-facts";
import { type AccountOwner, cannotManage, serviceAccountKindDisplay } from "./service-account-kind";

test("only an account that uses the rights of its owner acts for a person", () => {
  const anna: ServiceAccountOwner = { kind: "person", userId: "11111111-1111-4111-8111-111111111111" };
  const base: ServiceAccountOwner = { kind: "resource", ref: { type: "grids.base", id: "1" } };
  expect(actsForPersonId({ owner: anna, access: "owner" })).toBe(anna.userId);
  expect(actsForPersonId({ owner: anna, access: "own" })).toBeNull();
  expect(actsForPersonId({ owner: base, access: "own" })).toBeNull();
  expect(actsForPersonId({ owner: { kind: "organization" }, access: "own" })).toBeNull();
  expect(actsForPersonId({ owner: undefined, access: undefined })).toBeNull();
});

test("the look of an account follows its owner, and one with all rights of its person stands out", () => {
  const { t } = accessMessages.resolve(["en"]);
  const look = (account: AccountOwner) => serviceAccountKindDisplay(account, t);
  for (const [serviceAccountOwner, expected] of [
    ["organization", { icon: "ti-robot", label: "Service account" }],
    ["object", { icon: "ti-robot", label: "Service account" }],
    ["person", { icon: "ti-robot" }],
    ["code", { icon: "ti-code", label: "Service account" }],
  ] as const) {
    expect(look({ serviceAccountOwner })).toEqual(expected);
    expect(look({ serviceAccountOwner, serviceAccountAccess: "own" })).toEqual(expected);
  }
  expect(look({ serviceAccountOwner: "person", serviceAccountAccess: "owner" })).toEqual({ icon: "ti-user-key", label: "Personal" });
  // An app from before says nothing about its entry, which must not break the list.
  expect(look({})).toEqual({ icon: "ti-key" });
});

test("only an account of the organization is offered Manage", () => {
  const limited = (["organization", "person", "object", "code"] as const).filter((serviceAccountOwner) =>
    cannotManage({ serviceAccountOwner }),
  );
  expect(limited).toEqual(["person", "object", "code"]);
  // Neither does an account of a person, whichever rights it uses.
  for (const serviceAccountAccess of ["own", "owner"] as const)
    expect(cannotManage({ serviceAccountOwner: "person", serviceAccountAccess })).toBe(true);
  // The account of an object keeps the Manage that its stored entry has.
  expect(cannotManage({ serviceAccountOwner: "object", permission: "admin" })).toBe(false);
});
