import { expect, test } from "bun:test";
import { SourceSyncInputSchema } from "@k2b/cloud/contracts";
import { buildSourceSnapshot, type DirectoryLists, SnapshotRefused } from "./snapshot";

const user = (uid: string, extra: Record<string, unknown> = {}) => ({
  uid: [uid],
  ipauniqueid: [`u-${uid}`],
  givenname: [uid],
  sn: ["Example"],
  mail: [`${uid}@example.test`],
  nsaccountlock: false,
  ...extra,
});
const group = (cn: string, members: { users?: string[]; groups?: string[] } = {}) => ({
  cn: [cn],
  ipauniqueid: [`g-${cn}`],
  description: [`${cn} group`],
  member_user: members.users ?? [],
  member_group: members.groups ?? [],
});
const scope = { baseGroups: ["staff"], excludedGroups: ["admins"], adminGroups: ["admins"] };
const lists = (extra: Partial<DirectoryLists> = {}): DirectoryLists => ({
  users: [
    user("ada", { krbprincipalexpiration: [{ __datetime__: "20301231235959Z" }], displayname: ["Ada L."] }),
    user("bob", { nsaccountlock: "TRUE" }),
    user("eve"),
  ],
  preservedUsers: [user("old")],
  groups: [
    group("staff", { groups: ["devs"] }),
    group("devs", { users: ["ada"] }),
    group("ops", { users: ["bob"] }),
    group("admins", { users: ["ada"] }),
    group("everyone", { groups: ["ops"] }),
  ],
  idRanges: [{ ipabaseid: ["1000000"], ipaidrangesize: ["200000"] }],
  ...extra,
});

test("a snapshot carries in-scope accounts with effective flat memberships, and every name the directory knows", () => {
  const snapshot = buildSourceSnapshot(lists(), { ...scope, baseGroups: ["staff", "everyone"] });
  expect(snapshot.accounts).toEqual([
    {
      externalId: "u-ada",
      handle: "ada",
      profile: "user",
      givenName: "ada",
      familyName: "Example",
      displayName: "Ada L.",
      email: "ada@example.test",
      expiresAt: "2030-12-31T23:59:59.000Z",
      locked: false,
      admin: true,
    },
    expect.objectContaining({ externalId: "u-bob", locked: true, admin: false, displayName: "bob Example", expiresAt: null }),
  ]);
  // Nesting resolves to effective pairs; the excluded group is not sent, though it still grants the admin claim.
  expect(snapshot.memberships.sort((a, b) => `${a.account}${a.group}`.localeCompare(`${b.account}${b.group}`))).toEqual([
    { group: "g-devs", account: "u-ada" },
    { group: "g-staff", account: "u-ada" },
    { group: "g-everyone", account: "u-bob" },
    { group: "g-ops", account: "u-bob" },
  ]);
  expect(snapshot.groups.map((g) => g.handle)).toEqual(["staff", "devs", "ops", "everyone"]);
  expect(snapshot.knownNames).toEqual(["ada", "admins", "bob", "devs", "eve", "everyone", "old", "ops", "staff"]);
  expect(snapshot.idRanges).toEqual([{ first: 1_000_000, last: 1_199_999 }]);
  expect(snapshot.skipped).toEqual([]);
  const input = { generation: 1, observedAt: "2030-01-01T00:00:00Z", final: true, ...snapshot };
  const { skipped: _skipped, ...contract } = input;
  expect(SourceSyncInputSchema.safeParse(contract).success).toBe(true);
});

test("entries the contract cannot carry are skipped and named, a cycle ends, and the reserved name or size refuses", () => {
  const snapshot = buildSourceSnapshot(
    lists({
      users: [user("ada"), user("a:b")],
      groups: [group("staff", { users: ["ada", "a:b"], groups: ["loop"] }), group("loop", { groups: ["staff"] }), group("x/y")],
    }),
    scope,
  );
  expect(snapshot.accounts.map((a) => a.handle)).toEqual(["ada"]);
  expect(snapshot.skipped).toEqual([
    { kind: "group", name: "x/y" },
    { kind: "account", name: "a:b" },
  ]);
  expect(snapshot.knownNames).not.toContain("a:b");
  expect(snapshot.memberships).toEqual([
    { group: "g-staff", account: "u-ada" },
    { group: "g-loop", account: "u-ada" },
  ]);

  expect(() => buildSourceSnapshot(lists({ groups: [group("cloud:admin")] }), scope)).toThrow(SnapshotRefused);
  const many = Array.from({ length: 2_001 }, (_, i) => user(`p${i}`));
  expect(() => buildSourceSnapshot(lists({ users: many, groups: [group("staff", { users: many.map((u) => u.uid[0]!) })] }), scope)).toThrow(
    "one snapshot carries at most 2000",
  );
});
