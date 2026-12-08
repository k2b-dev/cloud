import { expect, test } from "bun:test";
import type { SourceAccountBinding } from "@k2b/cloud/contracts";
import { mayManage } from "./index";
import {
  accountClassification,
  affectedAccounts,
  containedGroups,
  type DirectoryFacts,
  managersOf,
  membershipsOf,
  membersOf,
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
const binding: SourceAccountBinding = { owned: true, generation: 42, externalId: "ivy", usable: true, profile: "user" };

test("grants bridge no excluded group, cycles terminate, scope/admin guards see the complete subtree", () => {
  expect(containedGroups(facts, "staff")).toEqual(["cycle", "dev", "staff"]);
  expect(membersOf(facts, "staff")).toEqual(["ada"]);
  expect(membersOf(facts, "staff", true)).toEqual(["ada", "eve"]);
  expect(managersOf(facts, "staff")).toEqual(["ivy"]);
  expect(managersOf(facts, "dev")).toEqual(["ivy"]);
  expect(membershipsOf(facts, "ada")).toEqual(["cycle", "dev", "staff"]);
  expect(membershipsOf(facts, "eve")).toEqual([]);
  // A group Core cannot carry, such as FreeIPA's "trust admins", still bridges but is never sent.
  const named: DirectoryFacts = {
    ...facts,
    groups: [...facts.groups, group("trust admins")],
    memberUsers: [...facts.memberUsers, { group: "trust admins", member: "bob" }],
    memberGroups: [...facts.memberGroups, { group: "staff", member: "trust admins" }],
  };
  expect(membershipsOf(named, "bob")).toEqual(["staff"]);
  expect(membershipsOf(named, "bob", true)).toEqual(["staff", "trust admins"]);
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
  expect(accountClassification(facts, "ada", scope)).toEqual({ inScope: true, profile: "user", admin: false });
  expect(accountClassification(facts, "eve", scope)).toEqual({ inScope: true, profile: "guest", admin: true });
  expect(accountClassification(facts, "ivy", scope)).toEqual({ inScope: false, profile: "guest", admin: false });
});
