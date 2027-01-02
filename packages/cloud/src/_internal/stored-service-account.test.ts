import { expect, test } from "bun:test";
import {
  actsForPersonId,
  isCodeAccount,
  isOrganizationAccount,
  isOwnAccountOfPerson,
  serviceAccountOwnerWord,
  usesOwnerRights,
} from "../access/service-account-facts";
import { type StoredServiceAccount, type StoredServiceAccountKind, withAccountFacts } from "./stored-service-account";

const anna = "11111111-1111-4111-8111-111111111111";
/** What the release before the facts stored with a message that waits. */
const before = (kind: StoredServiceAccountKind | null, more: Partial<StoredServiceAccount> = {}) => ({
  id: "22222222-2222-4222-8222-222222222222",
  name: "Nightly",
  kind,
  status: "active" as const,
  delegatedUserId: null,
  appId: null,
  resourceType: null,
  resourceId: null,
  createdBy: null,
  createdAt: "2026-12-01T10:00:00.000Z",
  ...more,
});

test("an account stored before the facts gives the same answers as its kind did", () => {
  const delegated = withAccountFacts(before("user_delegated", { delegatedUserId: anna }));
  expect({ person: actsForPersonId(delegated), uses: usesOwnerRights(delegated) }).toEqual({ person: anna, uses: true });
  const words = (["standalone", "agent", "user_delegated", "resource_bound", "code"] as const).map((kind) =>
    serviceAccountOwnerWord(
      withAccountFacts(before(kind, kind === "user_delegated" ? { delegatedUserId: anna } : { resourceType: "item", resourceId: "1" })),
    ),
  );
  expect(words).toEqual(["organization", "organization", "person", "object", "code"]);
  expect(isOrganizationAccount(withAccountFacts(before("agent")))).toBe(true);
});

test("an account that says nothing about itself gets no rights of a person or of the organization", () => {
  for (const account of [withAccountFacts(before(null)), withAccountFacts(before("user_delegated"))]) {
    expect(actsForPersonId(account)).toBeNull();
    expect(isOrganizationAccount(account) || isOwnAccountOfPerson(account)).toBe(false);
  }
});

test("the account of a Code stays one after its Code is gone, when only the stored column still says it", () => {
  const facts = { owner: { kind: "organization" as const }, access: "own" as const, managedBy: null };
  const gone = withAccountFacts(before("code", facts));
  expect({ code: isCodeAccount(gone), organization: isOrganizationAccount(gone) }).toEqual({ code: true, organization: false });
  expect(isOrganizationAccount(withAccountFacts(before("agent", facts)))).toBe(true);
});
