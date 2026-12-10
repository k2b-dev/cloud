import { expect, test } from "bun:test";
import { SourceSyncInputSchema } from "@k2b/cloud/contracts";
import { buildSourceSnapshot, type DirectoryLists, posixIdOf, readDirectoryLists, SnapshotRefused } from "./snapshot";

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
// The directory as observed at this time; Ada's account runs until the end of 2030.
const now = new Date("2030-01-01T00:00:00Z");
test.each([0, -1, 2 ** 31, 1.5, null, NaN, Infinity, "invalid"])("Core numeric IDs normalize unsupported values to null: %s", (value) => {
  expect(posixIdOf(value)).toBeNull();
});
test("Core numeric IDs accept positive signed 32-bit integers from full and direct reads", () => {
  expect(posixIdOf(["2147483647"])).toBe(2 ** 31 - 1);
  expect(posixIdOf(3000)).toBe(3000);
});
const scope = { baseGroups: ["staff"], realmGroups: ["staff"], excludedGroups: ["admins"], adminGroups: ["admins"] };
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

test("ID-range visibility is required for every snapshot and a denied read names the required operation", async () => {
  const methods: string[] = [];
  await expect(
    readDirectoryLists(async (method) => {
      methods.push(method);
      if (method === "idrange_find")
        return {
          id: 0,
          result: null,
          error: { code: 4301, name: "ACIError", kind: "rpc" as const, message: "Insufficient access" },
        };
      return { id: 0, error: null, result: { result: [], truncated: false } };
    }, 0),
  ).rejects.toThrow("Allow idrange_find and visibility of all ID ranges");
  expect(methods).toEqual(["group_find", "user_find", "user_find", "idrange_find"]);
});

test("every directory user, in scope or not and also a preserved one, keeps its Linux identity for the application", () => {
  const snapshot = buildSourceSnapshot(
    lists({
      users: [
        user("ada", { uidnumber: ["1284400012"], gidnumber: ["1284400012"], homedirectory: ["/home/ada"], loginshell: ["/bin/zsh"] }),
      ],
      preservedUsers: [user("old", { uidnumber: ["1284400099"] }), { uid: ["nameless"] }],
    }),
    scope,
    now,
  );
  expect(snapshot.linux).toEqual([
    {
      externalId: "u-ada",
      handle: "ada",
      uidNumber: 1_284_400_012,
      gidNumber: 1_284_400_012,
      home: "/home/ada",
      shell: "/bin/zsh",
      preserved: false,
    },
    { externalId: "u-old", handle: "old", uidNumber: 1_284_400_099, gidNumber: null, home: null, shell: null, preserved: true },
  ]);
  // Core receives the same identity for the accounts in scope, as its own FreeIPA sync kept it.
  expect(snapshot.accounts.find((account) => account.externalId === "u-ada")?.posix).toEqual({
    uidNumber: 1_284_400_012,
    primaryGidNumber: 1_284_400_012,
    homeDirectory: "/home/ada",
    loginShell: "/bin/zsh",
  });
});

test("an ID Core cannot store is none, and the account still reaches Core", () => {
  const snapshot = buildSourceSnapshot(
    lists({ users: [user("ada", { uidnumber: ["4294967295"], gidnumber: ["0"], homedirectory: ["/".repeat(1025)] })] }),
    scope,
    now,
  );
  expect(snapshot.accounts.map((account) => [account.handle, account.posix])).toEqual([
    ["ada", { uidNumber: null, primaryGidNumber: null, homeDirectory: null, loginShell: null }],
  ]);
});

test("the groups Core receives keep their Linux group IDs; an excluded group, root's ID and a group without one give none", () => {
  const gid = (cn: string, value: unknown, members: { users?: string[]; groups?: string[] } = {}) => ({
    ...group(cn, members),
    ...(value === undefined ? {} : { gidnumber: [value] }),
  });
  const snapshot = buildSourceSnapshot(
    lists({
      groups: [
        gid("staff", "2000", { groups: ["devs"] }),
        gid("devs", "0", { users: ["ada"] }),
        gid("ops", undefined, { users: ["bob"] }),
        gid("admins", "3000", { users: ["ada"] }),
        // IDs above the signed 32-bit range, as an ID range up to 2^32 - 1 gives them
        gid("everyone", "4294967295", { groups: ["ops"] }),
      ],
    }),
    { ...scope, baseGroups: ["staff", "everyone"] },
    now,
  );
  expect(snapshot.unixGroups).toEqual([
    { externalId: "g-staff", gidNumber: 2000 },
    { externalId: "g-everyone", gidNumber: 4_294_967_295 },
  ]);
  // Core stores signed 32-bit IDs: a larger one reaches Core as none, the group itself still does.
  expect(snapshot.groups.map((g) => [g.handle, g.gidNumber])).toEqual([
    ["staff", 2000],
    ["devs", null],
    ["ops", null],
    ["everyone", null],
  ]);
});

test("an excluded group between two others bridges no membership, as in Core's own FreeIPA sync", () => {
  const snapshot = buildSourceSnapshot(
    lists({
      groups: [
        group("staff", { groups: ["admins"] }),
        group("admins", { groups: ["devs"] }),
        group("devs", { users: ["ada"] }),
        group("ops", { users: ["bob"] }),
        group("everyone", { groups: ["ops"] }),
      ],
    }),
    { ...scope, baseGroups: ["devs", "everyone"], realmGroups: ["devs"] },
    now,
  );
  // Ada stays in devs; staff, reached only through the excluded admins group, gives her nothing.
  expect(snapshot.memberships.filter((pair) => pair.account === "u-ada")).toEqual([{ group: "g-devs", account: "u-ada" }]);
  // Scope and the admin claim still see every group.
  expect(snapshot.accounts.find((account) => account.externalId === "u-ada")).toMatchObject({ admin: true });
});

test("the application keeps every group with its direct members and managers, also excluded groups and people out of scope", () => {
  const snapshot = buildSourceSnapshot(
    lists({
      groups: [
        {
          ...group("staff", { users: ["ada", "ada", "ghost"], groups: ["devs", "admins"] }),
          gidnumber: ["2000"],
          membermanager_user: ["eve", "ghost"],
          membermanager_group: ["admins", "nameless"],
        },
        group("devs", { users: ["bob"] }),
        group("admins", { users: ["ada"] }),
        // without its unique ID an excluded group has no facts, and nothing relates to it
        { cn: ["nameless"], member_user: ["eve"] },
      ],
    }),
    { ...scope, excludedGroups: ["admins", "nameless"] },
    now,
  );
  expect(snapshot.directory).toEqual({
    groups: [
      { externalId: "g-staff", handle: "staff", description: "staff group", gidNumber: 2000, excluded: false },
      { externalId: "g-devs", handle: "devs", description: "devs group", gidNumber: null, excluded: false },
      { externalId: "g-admins", handle: "admins", description: "admins group", gidNumber: null, excluded: true },
    ],
    // a name the directory does not list as a user (here: ghost) relates to nothing; a repeated one counts once
    memberUsers: [
      { group: "g-staff", member: "u-ada" },
      { group: "g-devs", member: "u-bob" },
      { group: "g-admins", member: "u-ada" },
    ],
    memberGroups: [
      { group: "g-staff", member: "g-devs" },
      { group: "g-staff", member: "g-admins" },
    ],
    managerUsers: [{ group: "g-staff", member: "u-eve" }],
    managerGroups: [{ group: "g-staff", member: "g-admins" }],
  });
  // Core receives none of it: the excluded group stays out of its groups
  expect(snapshot.groups.map((g) => g.handle)).toEqual(["staff", "devs"]);
});

test("a snapshot carries in-scope accounts with effective flat memberships, and every name the directory knows", () => {
  const snapshot = buildSourceSnapshot(lists(), { ...scope, baseGroups: ["staff", "everyone"] }, now);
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
      posix: { uidNumber: null, primaryGidNumber: null, homeDirectory: null, loginShell: null },
    },
    // In scope through `everyone`, but in no realm group: a guest, as Core's FreeIPA sync classifies it.
    expect.objectContaining({
      externalId: "u-bob",
      profile: "guest",
      locked: true,
      admin: false,
      displayName: "bob Example",
      expiresAt: null,
    }),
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
  expect(snapshot.held).toEqual({ externalIds: ["u-bob"], handles: ["bob"] });
  expect(snapshot.expired).toEqual({ externalIds: [], handles: [] });
  const input = { generation: 1, observedAt: "2030-01-01T00:00:00Z", final: true, ...snapshot };
  const {
    skipped: _skipped,
    held: _held,
    expired: _expired,
    linux: _linux,
    unixGroups: _unixGroups,
    directory: _directory,
    ...contract
  } = input;
  expect(SourceSyncInputSchema.safeParse(contract).success).toBe(true);
});

test("an expired account is outside the scope and named for its rule; a locked one is held, also when it expired", () => {
  const staff = group("staff", { users: ["ada", "bob", "cyd"] });
  const expiry = (at: string) => ({ krbprincipalexpiration: [{ __datetime__: at }] });
  const snapshot = buildSourceSnapshot(
    lists({
      users: [
        user("ada", expiry("20291231235959Z")),
        user("bob", { ...expiry("20291231235959Z"), nsaccountlock: "TRUE" }),
        // Expiring exactly now counts as expired, as at sign-in.
        user("cyd", expiry("20300101000000Z")),
        user("dan", expiry("20300101000001Z")),
      ],
      groups: [staff, group("devs", { users: ["dan"] }), group("all", { groups: ["staff", "devs"] })],
    }),
    { ...scope, baseGroups: ["all"] },
    now,
  );
  expect(snapshot.accounts.map((a) => a.handle)).toEqual(["dan"]);
  expect(snapshot.memberships.every((m) => m.account === "u-dan")).toBe(true);
  expect(snapshot.expired).toEqual({ externalIds: ["u-ada", "u-bob", "u-cyd"], handles: ["ada", "bob", "cyd"] });
  expect(snapshot.held).toEqual({ externalIds: ["u-bob"], handles: ["bob"] });
  expect(snapshot.knownNames).toEqual(expect.arrayContaining(["ada", "bob", "cyd", "dan"]));
});

test("entries the contract cannot carry are skipped and named, a cycle ends, and the reserved name or size refuses", () => {
  const snapshot = buildSourceSnapshot(
    lists({
      users: [user("ada"), user("a:b")],
      groups: [group("staff", { users: ["ada", "a:b"], groups: ["loop"] }), group("loop", { groups: ["staff"] }), group("x/y")],
    }),
    scope,
    now,
  );
  expect(snapshot.accounts.map((a) => a.handle)).toEqual(["ada"]);
  expect(snapshot.skipped).toEqual([
    { kind: "group", name: "x/y" },
    { kind: "account", name: "a:b" },
  ]);
  expect(snapshot.knownNames).not.toContain("a:b");
  // A skipped user stays in the directory: its account waits instead of leaving by the rule.
  expect(snapshot.held).toEqual({ externalIds: ["u-a:b"], handles: ["a:b"] });
  expect(snapshot.memberships).toEqual([
    { group: "g-staff", account: "u-ada" },
    { group: "g-loop", account: "u-ada" },
  ]);

  expect(() => buildSourceSnapshot(lists({ groups: [group("cloud:admin")] }), scope, now)).toThrow(SnapshotRefused);
  // Without its unique ID an entry cannot be told apart from one that left: the whole snapshot is refused.
  expect(() => buildSourceSnapshot(lists({ users: [user("ada", { ipauniqueid: [] })] }), scope, now)).toThrow("without its unique ID");
  expect(() => buildSourceSnapshot(lists({ groups: [group("staff"), { ...group("devs"), ipauniqueid: [] }] }), scope, now)).toThrow(
    "without its unique ID",
  );
  const many = Array.from({ length: 2_001 }, (_, i) => user(`p${i}`));
  expect(() =>
    buildSourceSnapshot(lists({ users: many, groups: [group("staff", { users: many.map((u) => u.uid[0]!) })] }), scope, now),
  ).toThrow("one snapshot carries at most 2000");
});

test("more group relations than the application keeps refuse the snapshot before any is resolved", () => {
  // 40,001 relations in all, also of people out of scope and of managers: one above the bound
  const names = Array.from({ length: 10_000 }, (_, i) => `p${i}`);
  const crowded = { ...group("staff", { users: names }), membermanager_user: names };
  const busy = { ...group("devs", { users: names }), membermanager_user: [...names, "ada"] };
  expect(() => buildSourceSnapshot(lists({ groups: [crowded, busy] }), scope, now)).toThrow("keeps at most 40000");
  expect(() => buildSourceSnapshot(lists({ groups: [crowded, group("devs", { users: names })] }), scope, now)).not.toThrow();
});

test("a group or user named twice refuses the snapshot, so no entry stands in for another", () => {
  const admins = { ...group("admins"), membermanager_user: ["ada"] };
  // an excluded entry without its unique ID that shares a name with another
  const nameless = { cn: ["admins"], membermanager_user: ["eve"] };
  for (const extra of [
    { groups: [nameless, admins] },
    { groups: [admins, { ...group("other"), ipauniqueid: ["g-admins"] }] },
    { users: [user("ada"), user("ada", { ipauniqueid: ["u-other"] })] },
    { users: [user("ada"), user("eve", { ipauniqueid: ["u-ada"] })] },
  ])
    expect(() => buildSourceSnapshot(lists(extra), scope, now)).toThrow(SnapshotRefused);
});

test("an oversized directory is refused as soon as a bound is exceeded, before the rest is read or resolved", async () => {
  const many = Array.from({ length: 4_001 }, (_, i) => user(`p${i}`));
  expect(() => buildSourceSnapshot(lists({ users: many }), scope, now)).toThrow("one snapshot carries at most 4000");

  const sizes: Record<string, unknown>[] = [];
  const answer = (entries: unknown[], truncated = false) => ({ result: { result: entries, truncated }, error: null, id: 0 });
  const call = async (method: string, options: Record<string, unknown>) => {
    sizes.push({ method, ...options });
    if (method === "group_find") return answer([group("staff"), group("admins")]);
    return method === "user_find" && !options.preserved ? answer(many.slice(0, 3_999), true) : answer([]);
  };
  await expect(readDirectoryLists(call, 1)).rejects.toBeInstanceOf(SnapshotRefused);
  // Groups: the contract's 1000 plus the one excluded group; users: what the group names left of the 4000 names.
  expect(sizes).toEqual([
    { method: "group_find", all: true, no_members: false, sizelimit: 1_002 },
    { method: "user_find", all: true, sizelimit: 3_999 },
  ]);
});

test("a huge answer is refused by its size, and a used-up name budget never asks FreeIPA for an unlimited list", async () => {
  const methods: Record<string, unknown>[] = [];
  const tooLarge = {
    result: null,
    error: { code: 413, message: "too large", name: "ResponseTooLarge", kind: "too_large" as const },
    id: 0,
  };
  // One group whose member list names an oversized directory: the transport refuses it by bytes, nothing else is read.
  await expect(
    readDirectoryLists(async (method, options, maxResponseBytes) => {
      methods.push({ method, maxResponseBytes, ...options });
      return tooLarge;
    }, 0),
  ).rejects.toThrow("larger than 33554432 bytes");
  expect(methods).toEqual([{ method: "group_find", maxResponseBytes: 33_554_432, all: true, no_members: false, sizelimit: 1_001 }]);

  // 3001 excluded groups: the group bound is capped at the 4000 names, and no name is left for users.
  methods.length = 0;
  const groups = Array.from({ length: 4_000 }, (_, i) => group(`g${i}`));
  const answer = (entries: unknown[]) => ({ result: { result: entries, truncated: false }, error: null, id: 0 });
  await expect(
    readDirectoryLists(async (method, options) => {
      methods.push({ method, ...options });
      return answer(method === "group_find" ? groups : [user("late")]);
    }, 3_001),
  ).rejects.toBeInstanceOf(SnapshotRefused);
  expect(methods).toEqual([
    { method: "group_find", all: true, no_members: false, sizelimit: 4_001 },
    { method: "user_find", all: true, sizelimit: 1 },
  ]);

  // Exactly 4000 names across groups and active users, no preserved user: one entry asked proves the list empty.
  methods.length = 0;
  const lists = await readDirectoryLists(async (method, options) => {
    methods.push({ method, ...options });
    if (method === "group_find") return answer([group("staff"), group("admins")]);
    return answer(method === "user_find" && !options.preserved ? Array.from({ length: 3_998 }, (_, i) => user(`p${i}`)) : []);
  }, 1);
  expect(lists.users.length + lists.groups.length).toBe(4_000);
  expect(methods.map((call) => call.sizelimit)).toEqual([1_002, 3_999, 1, 33]);
  expect(methods.some((call) => call.sizelimit === 0)).toBe(false);
});

test("user private groups retain their read-only marker in the stored directory facts", () => {
  const snapshot = buildSourceSnapshot(
    { users: [], preservedUsers: [], idRanges: [], groups: [{ ...group("private"), objectclass: ["mepManagedEntry"] }] },
    scope,
    now,
  );
  expect(snapshot.directory.groups[0]?.privateGroup).toBe(true);
});
