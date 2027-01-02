import { describe, expect, test } from "bun:test";
import { type AccessEntry, type AccessMember, AccessMemberSchema, toAccessMember } from "../contracts/shared";
import { accessMemberEntries } from "./access-members";

const jana = "11111111-1111-4111-8111-111111111111";
const team = "22222222-2222-4222-8222-222222222222";
const agent = "33333333-3333-4333-8333-333333333333";

const members: AccessMember[] = [
  { principal: { type: "user", userId: jana }, permission: "admin", displayName: "Jana Berger", avatarHash: "abc" },
  { principal: { type: "group", groupId: team }, permission: "write", displayName: "Lager-Team" },
  {
    principal: { type: "service_account", serviceAccountId: agent },
    permission: "read",
    displayName: "Inventur",
    serviceAccountOwner: "organization",
  },
  { principal: { type: "authenticated" }, permission: "read" },
  { principal: { type: "public" }, permission: "read" },
  { principal: { type: "user", userId: team }, permission: "none", displayName: "Removed" },
];

describe("accessMemberEntries", () => {
  test("names every principal and its role in the access dialog's words, marking the viewer", () => {
    const entries = accessMemberEntries(members, { currentUserId: jana, locale: "en" });
    expect(entries.map((entry) => [entry.name, entry.kind, entry.role, entry.self ?? false])).toEqual([
      ["Jana Berger", "person", "Manage", true],
      ["Lager-Team", "group", "Edit", false],
      ["Inventur", "service", "View", false],
      ["All signed-in people", "everyone", "View", false],
      ["Public", "public", "View", false],
    ]);
    expect(entries[0]?.src).toBe(`/api/accounts/users/${jana}/avatar?rev=abc`);
    expect(entries[2]?.detail).toBe("Service account");
    expect(new Set(entries.map((entry) => entry.id)).size).toBe(entries.length);
  });

  test("names service accounts by whose they are, as the access dialog does", () => {
    const accounts = [
      { serviceAccountOwner: "organization", serviceAccountAccess: "own" },
      { serviceAccountOwner: "person", serviceAccountAccess: "owner" },
      { serviceAccountOwner: "object", serviceAccountAccess: "own" },
    ] as const;
    const entries = accessMemberEntries(
      accounts.map((whose, index) => ({
        principal: { type: "service_account", serviceAccountId: `${index}${agent.slice(1)}` },
        permission: "read",
        displayName: `Account ${index}`,
        ...whose,
      })),
      { locale: "en" },
    );
    expect(entries.map((entry) => entry.detail)).toEqual(["Service account", "Personal", "Service account"]);
  });

  test("carries whose account it is and whose rights it uses, and not the name of the owner", () => {
    const entry: AccessEntry = { ...members[2]!, id: "1", createdAt: "2026-11-05T00:00:00.000Z" };
    const whose = { serviceAccountOwner: "person", serviceAccountAccess: "owner" } as const;
    const member = toAccessMember({ ...entry, ...whose, serviceAccountOwnerName: "Jana Berger" });
    expect(AccessMemberSchema.parse(member)).toEqual({ ...members[2]!, ...whose });
  });

  test("a member whose entry gives no access now says so and has no role", () => {
    const paused = { ...members[2]!, serviceAccountOwner: undefined, atRest: true as const };
    expect(accessMemberEntries([paused], { locale: "en" })[0]).toMatchObject({
      detail: "Paused: this entry gives no access now.",
      role: "",
    });
  });

  test("takes the word of the server for an account that an app looks after", () => {
    const entries = accessMemberEntries(
      [
        {
          principal: { type: "service_account", serviceAccountId: agent },
          permission: "read",
          displayName: "Empfang",
          serviceAccountOwner: "organization",
          serviceAccountDescription: "Agent",
        },
      ],
      { locale: "de" },
    );
    expect(entries.map((entry) => [entry.name, entry.kind, entry.detail, entry.role])).toEqual([
      ["Empfang", "service", "Agent", "Ansehen"],
    ]);
  });

  test("speaks the request locale", () => {
    const entries = accessMemberEntries(members, { currentUserId: null, locale: "de" });
    expect(entries.map((entry) => entry.role)).toEqual(["Verwalten", "Bearbeiten", "Ansehen", "Ansehen", "Ansehen"]);
    expect(entries[3]?.name).toBe("Alle angemeldeten Personen");
  });
});
