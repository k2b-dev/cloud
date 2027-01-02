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

test("a list reads the new word first, and an entry of an app from before keeps its look", () => {
  const { t } = accessMessages.resolve(["en"]);
  const look = (account: AccountOwner) => serviceAccountKindDisplay(account, t);
  const before = [
    ["standalone", "organization", { icon: "ti-robot", label: "Service account" }],
    ["agent", "organization", { icon: "ti-robot", label: "Service account" }],
    ["resource_bound", "object", { icon: "ti-robot", label: "Service account" }],
    ["user_delegated", "person", { icon: "ti-user-key", label: "Personal" }],
    ["code", "code", { icon: "ti-code", label: "Service account" }],
  ] as const;
  for (const [serviceAccountKind, serviceAccountOwner, expected] of before) {
    expect(look({ serviceAccountKind })).toEqual(expected);
    expect(look({ serviceAccountKind, serviceAccountOwner })).toEqual(expected);
  }
  expect(look({})).toEqual({ icon: "ti-key" });
  // The word alone is enough, and it counts where the two differ.
  expect(look({ serviceAccountOwner: "organization" })).toEqual({ icon: "ti-robot", label: "Service account" });
  expect(look({ serviceAccountOwner: "person" })).toEqual({ icon: "ti-robot" });
  expect(look({ serviceAccountOwner: "code", serviceAccountKind: "agent" })).toEqual({ icon: "ti-code", label: "Service account" });
});

test("only an account of the organization is offered Manage", () => {
  const limited = (["organization", "person", "object", "code"] as const).filter((serviceAccountOwner) =>
    cannotManage({ serviceAccountOwner }),
  );
  expect(limited).toEqual(["person", "object", "code"]);
  expect(
    (["standalone", "agent", "user_delegated", "resource_bound", "code"] as const).filter((kind) =>
      cannotManage({ serviceAccountKind: kind }),
    ),
  ).toEqual(["resource_bound", "code"]);
  // The account of an object keeps the Manage that its stored entry has.
  expect(cannotManage({ serviceAccountOwner: "object", permission: "admin" })).toBe(false);
});
