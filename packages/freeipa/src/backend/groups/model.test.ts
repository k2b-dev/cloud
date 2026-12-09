import { expect, test } from "bun:test";
import type { SourceAccountBinding } from "@k2b/cloud/contracts";
import { sourceAccountOf } from "../accounts/snapshot";
import { mayManage } from "./index";
import {
  accountClassifier,
  affectedAccounts,
  containedGroups,
  type DirectoryFacts,
  effectiveMembers,
  managersOf,
  membershipReader,
  membersOf,
  peopleOf,
  viaGroups,
} from "./model";

const group = (handle: string, excluded = false) => ({ externalId: handle, handle, description: null, gidNumber: null, excluded });
const facts: DirectoryFacts = {
  generation: 42,
  version: "0",
  ready: true,
  syncDue: false,
  accounts: [],
  users: [],
  groups: [group("staff"), group("dev"), group("cycle"), group("hidden", true), group("leads")],
  memberUsers: [
    { group: "dev", member: "ada" },
    { group: "hidden", member: "eve" },
    { group: "leads", member: "ivy" },
  ],
  memberGroups: [
    { group: "staff", member: "dev" },
    { group: "staff", member: "hidden" },
    { group: "dev", member: "cycle" },
    { group: "cycle", member: "dev" },
  ],
  managerUsers: [{ group: "dev", member: "ivy" }],
  managerGroups: [
    { group: "staff", member: "leads" },
    { group: "dev", member: "hidden" },
  ],
};
const account = (handle: string, displayName: string | null) => ({ externalId: handle, displayName });
const binding: SourceAccountBinding = { owned: true, generation: 42, externalId: "ivy", usable: true, profile: "user" };

test("grants bridge no excluded group, cycles terminate, scope/admin guards see the complete subtree", () => {
  expect(containedGroups(facts, "staff")).toEqual(["cycle", "dev", "staff"]);
  expect(membersOf(facts, "staff")).toEqual(["ada"]);
  expect(membersOf(facts, "staff", true)).toEqual(["ada", "eve"]);
  expect(managersOf(facts, "staff")).toEqual(["ivy"]);
  expect(managersOf(facts, "dev")).toEqual(["ivy"]);
  expect(membershipReader(facts)("ada")).toEqual(["cycle", "dev", "staff"]);
  expect(membershipReader(facts)("eve")).toEqual([]);
  // A group Core cannot carry, such as FreeIPA's "trust admins", still bridges but is never sent.
  const named: DirectoryFacts = {
    ...facts,
    groups: [...facts.groups, group("trust admins")],
    memberUsers: [...facts.memberUsers, { group: "trust admins", member: "bob" }],
    memberGroups: [...facts.memberGroups, { group: "staff", member: "trust admins" }],
  };
  expect(membershipReader(named)("bob")).toEqual(["staff"]);
  expect(membershipReader(named, true)("bob")).toEqual(["staff", "trust admins"]);
  expect(affectedAccounts(facts, { operation: "delete", id: "staff" })).toEqual(["ada", "eve"]);
  expect(affectedAccounts(facts, { operation: "member_remove", id: "staff", member: { kind: "group", externalId: "hidden" } })).toEqual([
    "eve",
  ]);
  // Even an alternate surviving membership is guarded; this is parity with Core's existing administrator rule.
  expect(affectedAccounts(facts, { operation: "member_remove", id: "staff", member: { kind: "user", externalId: "ada" } })).toEqual([
    "ada",
  ]);
});

test("effective managers need a stable usable Core binding and complete facts from the applied generation", () => {
  const actor = { userId: "core-ivy", roles: ["user"] };
  expect(mayManage(actor, facts, "staff", binding, binding)).toBe(true);
  expect(mayManage(actor, facts, "cycle", binding, binding)).toBe(false);
  for (const patch of [
    { owned: false },
    { externalId: "other" },
    { externalId: null },
    { usable: false },
    { profile: "guest" as const },
    { generation: 43 },
  ]) {
    expect(mayManage(actor, facts, "staff", binding, { ...binding, ...patch })).toBe(false);
    expect(mayManage(actor, facts, "staff", { ...binding, ...patch }, binding)).toBe(false);
  }
  expect(mayManage(actor, { ...facts, ready: false }, "staff", binding, binding)).toBe(false);
  expect(mayManage(actor, { ...facts, syncDue: true }, "staff", binding, binding)).toBe(false);
  expect(
    mayManage(
      { userId: "local-admin", roles: ["admin"] },
      facts,
      "staff",
      { ...binding, externalId: null },
      { ...binding, externalId: null },
    ),
  ).toBe(true);
});

test("account scope, profile and administrator classification use the full graph including excluded bridges", () => {
  const scope = { baseGroups: ["staff"], realmGroups: ["dev"], adminGroups: ["hidden"], excludedGroups: ["hidden"] };
  const classify = accountClassifier(facts, scope);
  expect(classify("ada")).toEqual({ inScope: true, profile: "user", admin: false });
  expect(classify("eve")).toEqual({ inScope: true, profile: "guest", admin: true });
  expect(classify("ivy")).toEqual({ inScope: false, profile: "guest", admin: false });
});

test("a group write classes an account as the snapshot and the sign-in do", () => {
  const scope = { baseGroups: ["staff"], realmGroups: ["dev"], adminGroups: ["hidden"], excludedGroups: ["hidden"] };
  const classify = accountClassifier(facts, scope);
  // the fixture's group IDs are their handles
  const memberships = membershipReader(facts, true);
  for (const handle of ["ada", "eve", "ivy"]) {
    const classed = classify(handle);
    const account = sourceAccountOf({ uid: [handle], ipauniqueid: [`u-${handle}`] }, new Set(memberships(handle)), scope);
    if (!classed.inScope) expect(account, handle).toBe("out_of_scope");
    else expect(account, handle).toMatchObject({ profile: classed.profile, admin: classed.admin });
  }
});

test("L2: one closure gives every group the people membersOf finds, through cycles and never through excluded groups", () => {
  const closure = effectiveMembers(facts);
  for (const g of facts.groups.filter((g) => !g.excluded))
    expect([...(closure.get(g.externalId) ?? [])].sort(), g.externalId).toEqual(membersOf(facts, g.externalId));
  expect(closure.has("hidden")).toBe(false);
  // dev and cycle contain each other: one component, one shared set.
  expect(closure.get("dev")).toBe(closure.get("cycle"));
  // A deep chain stays iterative: no call stack per nesting level.
  const chain = Array.from({ length: 20_000 }, (_, n) => group(`c${n}`));
  const deep: DirectoryFacts = {
    ...facts,
    groups: chain,
    memberUsers: [{ group: "c19999", member: "ada" }],
    memberGroups: chain.slice(1).map((g, n) => ({ group: `c${n}`, member: g.externalId })),
    managerUsers: [],
    managerGroups: [],
  };
  expect([...(effectiveMembers(deep).get("c0") ?? [])]).toEqual(["ada"]);
  expect(managersOf(facts, "staff", closure)).toEqual(managersOf(facts, "staff"));
});

test("L3: an effective member names the group directly inside the opened group on the shortest path, then the first handle; direct members name none", () => {
  const nested: DirectoryFacts = {
    ...facts,
    groups: [group("staff"), group("ops"), group("dev"), group("team"), group("beta"), group("alpha"), group("hidden", true)],
    memberUsers: [
      { group: "staff", member: "cyd" },
      { group: "ops", member: "cyd" },
      { group: "team", member: "ada" },
      { group: "ops", member: "ada" },
      { group: "team", member: "bob" },
      { group: "beta", member: "dan" },
      { group: "alpha", member: "dan" },
      { group: "hidden", member: "eve" },
      { group: "team", member: "eve" },
    ],
    memberGroups: [
      { group: "staff", member: "dev" },
      { group: "staff", member: "ops" },
      { group: "dev", member: "team" },
      { group: "staff", member: "beta" },
      { group: "staff", member: "alpha" },
      { group: "staff", member: "hidden" },
      { group: "hidden", member: "team" },
      { group: "team", member: "staff" },
    ],
  };
  const via = viaGroups(nested, "staff");
  expect(Object.fromEntries([...via].map(([person, g]) => [person, g?.handle ?? null]))).toEqual({
    cyd: null,
    ada: "ops",
    // staff → dev → team lists bob: the row names dev, the group this page contains.
    bob: "dev",
    dan: "alpha",
    eve: "dev",
  });
  expect(via.get("ada")).toEqual({ externalId: "ops", handle: "ops" });
  expect([...via.keys()].sort()).toEqual(membersOf(nested, "staff"));
  expect(viaGroups(nested, "hidden").size).toBe(0);
});

test("L2/L3: the closure, via and manager sets agree with the per-group traversal on seeded random graphs", () => {
  // Fixed seed: cycles, self-loops, duplicate edges and excluded groups without depending on the run.
  let seed = 0x5eed;
  const random = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  for (let round = 0; round < 300; round++) {
    const groups = Array.from({ length: 8 }, (_, n) => group(`g${n}`, random(5) === 0));
    const edges = (count: number, member: (n: number) => string) =>
      Array.from({ length: count }, () => ({ group: `g${random(8)}`, member: member(random(8)) }));
    const graph: DirectoryFacts = {
      ...facts,
      groups,
      memberGroups: edges(random(14), (n) => `g${n}`),
      memberUsers: edges(random(10), (n) => `p${n % 6}`),
      managerUsers: [],
      managerGroups: edges(random(4), (n) => `g${n}`),
    };
    const closure = effectiveMembers(graph);
    for (const root of groups.filter((g) => !g.excluded).map((g) => g.externalId)) {
      const expected = membersOf(graph, root);
      expect([...(closure.get(root) ?? [])].sort()).toEqual(expected);
      expect(managersOf(graph, root, closure)).toEqual(managersOf(graph, root));
      const via = viaGroups(graph, root);
      expect([...via.keys()].sort()).toEqual(expected);
      const inside = new Set(graph.memberGroups.filter((e) => e.group === root && e.member !== root).map((e) => e.member));
      for (const [person, step] of via) {
        if (step === null) expect(graph.memberUsers.some((e) => e.group === root && e.member === person)).toBe(true);
        else {
          expect(inside.has(step.externalId)).toBe(true);
          expect(membersOf(graph, step.externalId)).toContain(person);
        }
      }
    }
  }
});

test("L1: people carry the stored snapshot name; out-of-scope directory users and unnamed accounts carry null", () => {
  const named: DirectoryFacts = {
    ...facts,
    users: [
      { externalId: "ada", handle: "ada" },
      { externalId: "bob", handle: "bob" },
      { externalId: "out", handle: "out" },
    ],
    accounts: [account("ada", "Ada Lovelace"), account("bob", null)],
  };
  expect(peopleOf(named)).toEqual([
    { externalId: "ada", handle: "ada", displayName: "Ada Lovelace" },
    { externalId: "bob", handle: "bob", displayName: null },
    { externalId: "out", handle: "out", displayName: null },
  ]);
  expect(peopleOf(named, new Set(["out", "ghost"]))).toEqual([{ externalId: "out", handle: "out", displayName: null }]);
});
