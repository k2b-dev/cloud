import { beforeAll, beforeEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { suiteFor } from "../../../../../scripts/fixtures/test-infra";
import { migrate } from "../../migrate";
import { storeSyncFacts } from "../accounts/linux";
import type { GroupFacts } from "../accounts/snapshot";
import { groupManagers, groupMembers, isGroupManager, managedGroups } from "./facts";

const group = (handle: string, excluded = false) => ({
  externalId: `g-${handle}`,
  handle,
  description: null,
  gidNumber: null,
  excluded,
});
const edges = (pairs: [string, string][]) => pairs.map(([group, member]) => ({ group, member }));

// staff contains devs and the excluded admins; devs and loop contain each other. leads, with sub inside, and the
// excluded admins manage staff, as does ivy directly; ivy also manages devs.
const directory: GroupFacts = {
  groups: [group("staff"), group("devs"), group("loop"), group("admins", true), group("ops"), group("leads"), group("sub")],
  memberUsers: edges([
    ["g-staff", "u-ada"],
    ["g-devs", "u-bob"],
    ["g-loop", "u-cyd"],
    ["g-admins", "u-eve"],
    ["g-ops", "u-fay"],
    ["g-leads", "u-gus"],
    ["g-sub", "u-hal"],
  ]),
  memberGroups: edges([
    ["g-staff", "g-devs"],
    ["g-staff", "g-admins"],
    ["g-devs", "g-loop"],
    ["g-loop", "g-devs"],
    ["g-admins", "g-ops"],
    ["g-leads", "g-sub"],
  ]),
  managerUsers: edges([
    ["g-staff", "u-ivy"],
    ["g-devs", "u-ivy"],
  ]),
  managerGroups: edges([
    ["g-staff", "g-leads"],
    ["g-staff", "g-admins"],
  ]),
};
const store = (generation: number, facts: GroupFacts) =>
  storeSyncFacts(generation, { identities: [], groups: [], memberships: [], directory: facts });
const none: GroupFacts = { groups: [], memberUsers: [], memberGroups: [], managerUsers: [], managerGroups: [] };

suiteFor("database")("FreeIPA group facts", () => {
  beforeAll(async () => {
    await migrate();
  });
  beforeEach(async () => {
    await sql`DELETE FROM freeipa.directory_groups`;
    await sql`DELETE FROM freeipa.linux_identity_state`;
    await sql`DELETE FROM freeipa.directory_state`;
  });

  test("without a stored sync there is no generation and nobody is a member or manager", async () => {
    expect(await groupMembers("g-staff")).toEqual({ generation: null, data: [] });
    expect(await isGroupManager("u-ivy", "g-staff")).toEqual({ generation: null, data: false });
    // after an update, Linux facts an earlier version stored give the group facts no generation
    await sql`INSERT INTO freeipa.linux_identity_state (id, generation, stored_at) VALUES (true, 39, now())`;
    expect(await managedGroups("u-ivy")).toEqual({ generation: null, data: [] });
  });

  test("nobody manages an excluded group, as Core never receives it", async () => {
    await store(42, {
      ...directory,
      managerUsers: [...directory.managerUsers, { group: "g-admins", member: "u-ivy" }],
      managerGroups: [...directory.managerGroups, { group: "g-admins", member: "g-leads" }],
    });
    expect(await groupManagers("g-admins")).toEqual({ generation: 42, data: [] });
    expect((await isGroupManager("u-ivy", "g-admins")).data).toBe(false);
    expect((await managedGroups("u-ivy")).data).toEqual(["g-devs", "g-staff"]);
    expect((await managedGroups("u-gus")).data).toEqual(["g-staff"]);
  });

  test("members come through nesting and end at a cycle; an excluded group passes on none of its members", async () => {
    await store(40, directory);
    expect(await groupMembers("g-staff")).toEqual({ generation: 40, data: ["u-ada", "u-bob", "u-cyd"] });
    expect((await groupMembers("g-loop")).data).toEqual(["u-bob", "u-cyd"]);
    // the excluded group keeps its own members; the group it contains adds nothing
    expect((await groupMembers("g-admins")).data).toEqual(["u-eve"]);
    expect((await groupMembers("g-unknown")).data).toEqual([]);
  });

  test("managers are manager users and the members of manager groups, never through an excluded group", async () => {
    await store(41, directory);
    expect(await groupManagers("g-staff")).toEqual({ generation: 41, data: ["u-gus", "u-hal", "u-ivy"] });
    expect((await groupManagers("g-devs")).data).toEqual(["u-ivy"]);
    expect(await isGroupManager("u-hal", "g-staff")).toEqual({ generation: 41, data: true });
    expect((await isGroupManager("u-eve", "g-staff")).data).toBe(false);
    expect((await isGroupManager("u-ada", "g-staff")).data).toBe(false);

    expect(await managedGroups("u-ivy")).toEqual({ generation: 41, data: ["g-devs", "g-staff"] });
    expect((await managedGroups("u-hal")).data).toEqual(["g-staff"]);
    expect((await managedGroups("u-eve")).data).toEqual([]);
    expect((await managedGroups("u-fay")).data).toEqual([]);
  });

  test("the next sync replaces the group facts with the Linux facts; an older one keeps nothing", async () => {
    await store(50, directory);
    await store(51, none);
    await store(50, directory);
    expect(await groupMembers("g-staff")).toEqual({ generation: 51, data: [] });
    expect(await managedGroups("u-ivy")).toEqual({ generation: 51, data: [] });
    const [left] = await sql<{ count: string }[]>`
      SELECT (SELECT count(*) FROM freeipa.directory_member_users) + (SELECT count(*) FROM freeipa.directory_member_groups)
        + (SELECT count(*) FROM freeipa.directory_manager_users) + (SELECT count(*) FROM freeipa.directory_manager_groups)
        AS count`;
    expect(Number(left?.count)).toBe(0);
  });
});
