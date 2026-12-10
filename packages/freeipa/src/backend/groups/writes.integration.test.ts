import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import {
  ACCOUNT_SOURCE_LIMITS,
  SourceCoreAccountRefSchema,
  SourceGroupRemoveInputSchema,
  SourceGroupUpsertInputSchema,
  SourceMembershipsInputSchema,
  type SourceSyncResult,
} from "@k2b/cloud/contracts";
import { accountSource } from "@k2b/cloud/services";
import { accountIdentities } from "@k2b/cloud/services/accounts/identities";
import { buildProjectedUser } from "@k2b/cloud/services/session/user";
import * as settings from "@k2b/cloud/services/settings";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { bindProcessApplicationId, clearProcessApplicationId } from "../../../../cloud/src/_internal/process-identity";
import { switchSourceOwner } from "../../../../cloud/src/services/account-source/owner";
import { migrate } from "../../migrate";
import { directoryVersion, storeSyncFacts } from "../accounts/linux";
import type { SnapshotScope, SourceSnapshot } from "../accounts/snapshot";
import { readUnixIdentity } from "../drives/unix";
import { directoryWith, type GroupCall } from "./directory";
import { groupMembers } from "./facts";
import { createGroupService, type GroupDeps } from "./index";
import type { GroupActor, Relation } from "./model";
import { drainPending, PENDING_BATCH_SIZE, pendingDecision } from "./pending";
import { commitChange, pendingForGroup, pendingOfGroup, readFacts } from "./store";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const admin: GroupActor = { userId: id(1), roles: ["user", "admin"] };
const manager: GroupActor = { userId: id(2), roles: ["user"] };
const other: GroupActor = { userId: id(3), roles: ["user", "group-manager"] };
const person = (handle: string) => ({
  externalId: `u-${handle}`,
  handle,
  profile: "user" as const,
  givenName: handle,
  familyName: "Example",
  displayName: `${handle} Example`,
  email: `${handle}@example.test`,
  expiresAt: null,
  locked: false,
  admin: false,
});
const group = (handle: string, gidNumber: number | null = null, excluded = false) => ({
  externalId: `g-${handle}`,
  handle,
  description: `${handle} description`,
  gidNumber,
  excluded,
});
const directory: SourceSnapshot["directory"] = {
  groups: [group("staff", 2000), group("dev"), group("leads"), group("hidden", null, true)],
  memberUsers: [
    { group: "g-dev", member: "u-ada" },
    { group: "g-hidden", member: "u-eve" },
    { group: "g-leads", member: "u-ivy" },
  ],
  memberGroups: [
    { group: "g-staff", member: "g-dev" },
    { group: "g-staff", member: "g-hidden" },
  ],
  managerUsers: [],
  managerGroups: [{ group: "g-staff", member: "g-leads" }],
};
const accounts = [person("ada"), person("ivy"), person("eve")];
const accepted: SourceSyncResult = {
  accounts: { created: 0, updated: 1, removed: 0, skipped: 0 },
  groups: { created: 0, updated: 1, deleted: 0 },
  memberships: 1,
  conflicts: [],
  protectedAdmins: [],
};
const unavailable = () => ({
  ok: false as const,
  error: { code: "account_source_unavailable" as const, status: 503 as const, message: "Core is busy" },
});
const seed = (generation = 42, expectedVersion?: string) =>
  storeSyncFacts(
    generation,
    {
      accounts,
      directory,
      groups: [{ externalId: "g-staff", gidNumber: 2000 }],
      memberships: [{ account: "u-ada", group: "g-staff" }],
      identities: accounts.map((a, n) => ({
        externalId: a.externalId,
        handle: a.handle,
        uidNumber: 1000 + n,
        gidNumber: 1000 + n,
        home: `/home/${a.handle}`,
        shell: "/bin/bash",
        preserved: false,
      })),
    },
    expectedVersion,
  );

const fixture = () => {
  let clock = 0;
  const calls: { method: string; args: string[]; options: Record<string, unknown> }[] = [];
  const core: { method: string; input: unknown }[] = [];
  const audits: Parameters<GroupDeps["audit"]>[0][] = [];
  const state = {
    owned: true,
    failCore: false,
    rpcFailure: false,
    transportFailure: false,
    memberFailure: false,
    privateGroup: false,
    guard: [] as { externalId: string; handle: string; displayName: string | null }[],
    guardCalls: 0,
    postGuard: false,
    conflict: false,
    protected: false,
    generation: 42,
    afterGeneration: false,
    hook: null as null | (() => Promise<void>),
    resyncs: 0,
    schedules: 0,
    scope: { baseGroups: [], realmGroups: [], excludedGroups: [], adminGroups: [] } as SnapshotScope,
  };
  const reply = (entry: Record<string, unknown>): Awaited<ReturnType<GroupCall>> => ({ id: 0, error: null, result: { result: entry } });
  const call: GroupCall = async (method, args, options) => {
    calls.push({ method, args, options });
    if (method === "group_show" || method === "user_show") {
      const handle = args[0] ?? "";
      const g = directory.groups.find((g) => g.handle === handle);
      return reply({
        ipauniqueid: [method === "group_show" ? `g-${handle}` : `u-${handle}`],
        cn: [handle],
        gidnumber: g?.gidNumber ? [String(g.gidNumber)] : [],
        description: [g?.description ?? ""],
        objectclass: state.privateGroup ? ["mepManagedEntry"] : [],
      });
    }
    if (state.hook) await state.hook();
    if (state.transportFailure) throw new Error("connection lost after write");
    if (state.rpcFailure)
      return { id: 0, result: null, error: { code: 4002, name: "DuplicateEntry", message: "Entry already exists", kind: "rpc" } };
    if (method.includes("member"))
      return {
        id: 0,
        error: null,
        result: { result: {}, failed: { member: { user: state.memberFailure ? [["ada", "Insufficient access"]] : [], group: [] } } },
      };
    if (method === "group_del") return reply({ failed: [] });
    const handle = args[0] ?? "";
    return reply({
      ipauniqueid: [`g-${handle}`],
      cn: [handle],
      description: [options.description ?? `${handle} description`],
      gidnumber: options.posix || options.nonposix === false ? ["3000"] : [],
    });
  };
  const result = () =>
    state.failCore
      ? unavailable()
      : {
          ok: true as const,
          data: {
            ...accepted,
            conflicts: state.conflict ? [{ kind: "membership" as const, externalId: "u-ada", code: "unknown_group" as const }] : [],
            protectedAdmins: state.protected ? [id(1)] : [],
          },
        };
  const source: GroupDeps["source"] = {
    status: async () => ({
      ok: true,
      data: {
        owned: state.owned,
        generation: state.generation,
        next: state.owned ? { generation: 100 + clock, observedAt: `2031-02-01T00:00:00.${String(++clock).padStart(6, "0")}Z` } : null,
      },
    }),
    externalIdOf: async (input) => {
      const { account } = SourceCoreAccountRefSchema.parse(input);
      const externalId = account === manager.userId ? "u-ivy" : account === other.userId ? "u-eve" : null;
      return {
        ok: true,
        data: {
          owned: state.owned,
          generation: state.afterGeneration ? state.generation++ : state.generation,
          externalId,
          usable: !!externalId,
          profile: externalId ? "user" : null,
        },
      };
    },
    reserveHandle: async (input) => {
      core.push({ method: "reserveHandle", input });
      return { ok: true, data: { handle: "new", reservation: "2031-02-01T00:00:00.000001Z" } };
    },
    releaseHandle: async (input) => {
      core.push({ method: "releaseHandle", input });
      return state.failCore ? unavailable() : { ok: true, data: { released: true } };
    },
    groupAccess: async () => ({ ok: true, data: { grants: 2, apps: [{ id: "grids", manages: false }] } }),
    adminGuard: async (input) => {
      core.push({ method: "adminGuard", input });
      state.guardCalls += 1;
      return {
        ok: true,
        data:
          state.guard.length && (!state.postGuard || state.guardCalls > 1)
            ? { outcome: "remove_admin_first", accounts: state.guard }
            : { outcome: "allowed" },
      };
    },
    setMemberships: async (input) => {
      core.push({ method: "setMemberships", input: SourceMembershipsInputSchema.parse(input) });
      return state.failCore
        ? unavailable()
        : {
            ok: true,
            data: {
              applied: true,
              conflicts: state.conflict ? [{ kind: "membership" as const, externalId: "u-ada", code: "unknown_group" as const }] : [],
            },
          };
    },
    upsertGroup: async (input) => {
      core.push({ method: "upsertGroup", input: SourceGroupUpsertInputSchema.parse(input) });
      return result();
    },
    removeGroup: async (input) => {
      core.push({ method: "removeGroup", input: SourceGroupRemoveInputSchema.parse(input) });
      return state.failCore ? unavailable() : { ok: true, data: { removed: true } };
    },
  };
  const service = createGroupService({
    source,
    scope: async () => state.scope,
    directory: directoryWith(async () => call),
    audit: async (entry) => {
      audits.push(entry);
    },
    notice: async () => "Operator notice",
    resync: async () => {
      state.resyncs += 1;
    },
    schedulePending: async () => {
      state.schedules += 1;
    },
  });
  return { service, state, calls, core, audits, source };
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("FreeIPA group writes", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("freeipa_group_writes");
    await migrate();
  });
  afterAll(async () => {
    await database?.drop();
  });
  beforeEach(async () => {
    await sql`TRUNCATE freeipa.directory_groups, freeipa.directory_accounts, freeipa.linux_identities,
      freeipa.linux_identity_state, freeipa.directory_state, freeipa.unix_groups, freeipa.core_pending CASCADE`.simple();
    await seed();
  });

  test("local Core admins create, update and convert groups; FreeIPA assigns the GID and one transaction stores Unix facts", async () => {
    const run = fixture();
    expect(await run.service.create(admin, { handle: "new" })).toMatchObject({
      ok: true,
      data: { group: { externalId: "g-new", gidNumber: null }, pending: { changes: 0 }, notice: "Operator notice" },
    });
    expect(run.core[0]).toEqual({ method: "reserveHandle", input: { kind: "group", handle: "new", exclusive: true } });
    expect(run.core.find((c) => c.method === "upsertGroup")?.input).toMatchObject({ group: { externalId: "g-new", handle: "new" } });
    expect(await run.service.update(admin, "g-staff", { description: "Updated" })).toMatchObject({ ok: true });
    expect((await readFacts()).groups.find((g) => g.externalId === "g-staff")?.description).toBe("Updated");
    expect(await run.service.makePosix(admin, "g-dev")).toMatchObject({ ok: true, data: { group: { gidNumber: 3000 } } });
    expect(
      await sql`SELECT 1 FROM freeipa.unix_memberships WHERE account_external_id = 'u-ada' AND group_external_id = 'g-dev'`,
    ).toHaveLength(1);
    expect((await readFacts()).version).toBe("3");
    expect(run.calls.filter((c) => !c.method.endsWith("_show")).map((c) => c.method)).toEqual(["group_add", "group_mod", "group_mod"]);
    expect(run.audits.filter((e) => e.outcome === "allowed").map((e) => e.action)).toEqual([
      "freeipa.group.create",
      "freeipa.group.update",
      "freeipa.group.make_posix",
    ]);
  });

  test("direct POSIX creation and conversion deliver the GID to Core before a full sync", async () => {
    await sql`TRUNCATE auth.users, auth.groups, auth.source_names CASCADE`.simple();
    await settings.set("freeipa.enable", true);
    await switchSourceOwner("freeipa", true);
    await sql`UPDATE auth.sources SET sync_generation = 0, reserved_generation = 0, final_observed_at = '-infinity'
      WHERE id = 'freeipa'`;
    bindProcessApplicationId("freeipa", ["accounts:source"]);
    try {
      expect(
        await accountSource.sync({
          generation: 42,
          observedAt: "2030-01-01T00:00:00Z",
          final: true,
          accounts,
          groups: directory.groups
            .filter((g) => !g.excluded)
            .map(({ externalId, handle, description, gidNumber }) => ({
              externalId,
              handle,
              description,
              gidNumber,
              label: null,
            })),
          memberships: [],
          knownNames: [],
        }),
      ).toMatchObject({ ok: true });
      await sql`INSERT INTO auth.users (id, uid, source, profile, is_admin) VALUES (${admin.userId}::uuid, 'keeper', 'core', 'user', true)`;
      const actor = {
        kind: "user" as const,
        user: buildProjectedUser({
          id: admin.userId,
          uid: "keeper",
          provider: "local",
          profile: "user",
          effective_admin: true,
        }),
      };
      const run = fixture();
      // Keep delivery queued so the test observes the durable handoff itself.
      run.state.failCore = true;
      expect(await run.service.makePosix(admin, "g-dev")).toMatchObject({ ok: true });
      expect(await run.service.create(admin, { handle: "posix", posix: true })).toMatchObject({ ok: true });
      expect(await drainPending(accountSource)).toMatchObject({ failed: 0, remaining: 0 });
      for (const name of ["dev", "posix"]) {
        const page = await accountIdentities.inventory(actor, { kind: "groups", provider: "ipa", name });
        expect(page.items).toMatchObject([{ name, gidNumber: 3000 }]);
      }
      expect((await readFacts()).syncDue).toBe(false);
    } finally {
      clearProcessApplicationId();
    }
  });

  test.each([2 ** 31, null, 2 ** 31 - 1])("direct group delivery normalizes Core's numeric ID: %s", async (gidNumber) => {
    await commitChange(await readFacts(), { operation: "make_posix", id: "g-dev" }, group("dev", gidNumber), "2031-01-01T00:00:00Z", {
      baseGroups: [],
      realmGroups: [],
      excludedGroups: [],
      adminGroups: [],
    });
    const [pending] = await sql`SELECT payload FROM freeipa.core_pending WHERE kind = 'group' AND external_id = 'g-dev'`;
    expect(pending?.payload.group.gidNumber).toBe(gidNumber === 2 ** 31 - 1 ? gidNumber : null);
  });

  test("a change to a group Core cannot carry stays local and queues nothing for Core", async () => {
    const run = fixture();
    await sql`INSERT INTO freeipa.directory_groups (external_id, handle, description, gid_number, excluded)
      VALUES ('g-trust admins', 'trust admins', NULL, NULL, false)`;
    expect(await run.service.update(admin, "g-trust admins", { description: "Updated" })).toMatchObject({
      ok: true,
      data: { pending: { changes: 0 } },
    });
    expect((await readFacts()).groups.find((g) => g.externalId === "g-trust admins")?.description).toBe("Updated");
    expect(run.core.some((c) => c.method === "upsertGroup")).toBe(false);
    expect(await sql`SELECT 1 FROM freeipa.core_pending`).toHaveLength(0);
  });

  test("effective managers change members only; platform group-manager roles alone grant nothing", async () => {
    const run = fixture();
    expect(await run.service.addMember(manager, "g-staff", { kind: "user", externalId: "u-ivy" })).toMatchObject({ ok: true });
    const accountWrite = run.core.find((c) => c.method === "setMemberships");
    expect(accountWrite?.input).toMatchObject({ externalId: "u-ivy", groups: ["g-leads", "g-staff"] });
    expect(await run.service.removeMember(manager, "g-staff", { kind: "user", externalId: "u-ivy" })).toMatchObject({ ok: true });
    expect(await run.service.addMember(manager, "g-staff", { kind: "group", externalId: "g-leads" })).toMatchObject({ ok: true });
    expect(await run.service.removeMember(manager, "g-staff", { kind: "group", externalId: "g-leads" })).toMatchObject({ ok: true });
    const count = run.calls.length;
    expect(await run.service.addMember(other, "g-staff", { kind: "user", externalId: "u-eve" })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(await run.service.addManager(manager, "g-staff", { kind: "user", externalId: "u-eve" })).toMatchObject({
      ok: false,
      error: { code: "forbidden" },
    });
    expect(await run.service.create(manager, { handle: "denied" })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(run.calls).toHaveLength(count);
  });

  test("administrators add and remove manager users and groups; each effective right follows the local graph immediately", async () => {
    const run = fixture();
    for (const member of [
      { kind: "user" as const, externalId: "u-eve" },
      { kind: "group" as const, externalId: "g-dev" },
    ]) {
      expect(await run.service.addManager(admin, "g-staff", member)).toMatchObject({ ok: true });
      expect(await run.service.removeManager(admin, "g-staff", member)).toMatchObject({ ok: true });
    }
    expect(run.calls.filter((c) => !c.method.endsWith("_show")).map((c) => c.method)).toEqual([
      "group_add_member_manager",
      "group_remove_member_manager",
      "group_add_member_manager",
      "group_remove_member_manager",
    ]);
    expect(await pendingForGroup("g-staff")).toMatchObject({ changes: 0 });
    expect((await readFacts()).version).toBe("4");
  });

  test("readers switch between direct and effective members and reject a stale search cursor", async () => {
    const run = fixture();
    expect(await run.service.members(other, "g-staff", true)).toMatchObject({ ok: true, data: { users: [], groups: [group("dev")] } });
    expect(await run.service.members(other, "g-staff")).toMatchObject({ ok: true, data: { users: [{ externalId: "u-ada" }] } });
    expect(await run.service.list(other, { after: "missing" })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    expect(await run.service.candidates(other, { kind: "user", after: "missing" })).toMatchObject({
      ok: false,
      error: { code: "invalid_input" },
    });
  });

  test("L1: people carry their snapshot name, out-of-scope people none, and user candidates match the name", async () => {
    const run = fixture();
    await sql`DELETE FROM freeipa.directory_accounts WHERE external_id = 'u-eve'`;
    expect(await run.service.candidates(other, { kind: "user", search: "IVY EX" })).toEqual({
      ok: true,
      data: { items: [{ externalId: "u-ivy", handle: "ivy", displayName: "ivy Example" }], next: null },
    });
    expect(await run.service.candidates(other, { kind: "user", search: "example" })).toMatchObject({
      ok: true,
      data: { items: [{ handle: "ada" }, { handle: "ivy" }] },
    });
    expect(await run.service.candidates(other, { kind: "user", search: "eve" })).toMatchObject({
      ok: true,
      data: { items: [{ externalId: "u-eve", displayName: null }] },
    });
    await sql`INSERT INTO freeipa.directory_member_users (group_external_id, account_external_id) VALUES ('g-staff', 'u-eve')`;
    await sql`INSERT INTO freeipa.directory_manager_users (group_external_id, account_external_id) VALUES ('g-staff', 'u-ada')`;
    const members = await run.service.members(other, "g-staff", true);
    expect(members.ok && members.data.users).toEqual([{ externalId: "u-eve", handle: "eve", displayName: null, via: null }]);
    const managers = await run.service.managers(other, "g-staff");
    expect(managers.ok && managers.data.users).toEqual([{ externalId: "u-ada", handle: "ada", displayName: "ada Example" }]);
  });

  test("L2: the service list counts effective people and applies the detail route's manager rule to each group", async () => {
    const run = fixture();
    const rows = (result: Awaited<ReturnType<typeof run.service.list>>) =>
      result.ok ? result.data.groups.map((g) => [g.handle, g.members, g.canManage]) : result.error.code;
    // Eve is only in the excluded group, which bridges nothing, so staff counts ada alone.
    expect(rows(await run.service.list(manager))).toEqual([
      ["dev", 1, false],
      ["leads", 1, false],
      ["staff", 1, true],
    ]);
    expect(rows(await run.service.list(admin))).toEqual([
      ["dev", 1, true],
      ["leads", 1, true],
      ["staff", 1, true],
    ]);
    expect(rows(await run.service.list(manager, { scope: "member" }))).toEqual([["leads", 1, false]]);
    await sql`UPDATE freeipa.directory_groups SET private_group = true WHERE external_id = 'g-staff'`;
    expect(rows(await run.service.list(admin, { search: "staff" }))).toEqual([["staff", 1, false]]);
  });

  test("L3: effective members name the group directly inside the opened group they belong through; direct members name none", async () => {
    const run = fixture();
    const users = async (direct = false) => {
      const result = await run.service.members(other, "g-staff", direct);
      return result.ok ? result.data.users.map((u) => [u.handle, u.via]) : result.error.code;
    };
    expect(await users()).toEqual([["ada", { externalId: "g-dev", handle: "dev" }]]);
    await sql`INSERT INTO freeipa.directory_member_users (group_external_id, account_external_id) VALUES ('g-staff', 'u-ada')`;
    expect(await users()).toEqual([["ada", null]]);
    expect(await users(true)).toEqual([["ada", null]]);
  });

  test("L4: parents and effective managers are named objects ordered by handle; excluded groups never appear", async () => {
    const run = fixture();
    await sql`INSERT INTO freeipa.directory_groups (external_id, handle, description, gid_number, excluded)
      VALUES ('g-alpha', 'alpha', NULL, NULL, false)`;
    await sql`INSERT INTO freeipa.directory_member_groups (group_external_id, member_external_id)
      VALUES ('g-alpha', 'g-dev'), ('g-hidden', 'g-dev')`;
    const detail = await run.service.get(other, "g-dev");
    expect(detail.ok && detail.data.parents).toEqual([
      { externalId: "g-alpha", handle: "alpha", description: null },
      { externalId: "g-staff", handle: "staff", description: "staff description" },
    ]);
    await sql`INSERT INTO freeipa.directory_manager_users (group_external_id, account_external_id) VALUES ('g-staff', 'u-eve')`;
    const managers = await run.service.managers(other, "g-staff");
    expect(managers.ok && managers.data.effective).toEqual([
      { externalId: "u-eve", handle: "eve", displayName: "eve Example" },
      { externalId: "u-ivy", handle: "ivy", displayName: "ivy Example" },
    ]);
  });

  test("admin guard names affected admins once, even through excluded groups and with another membership path", async () => {
    const run = fixture();
    run.state.guard = [{ externalId: "u-eve", handle: "eve", displayName: "Eve Example" }];
    expect(await run.service.remove(admin, "g-staff")).toMatchObject({
      ok: false,
      error: { code: "remove_admin_first", accounts: run.state.guard },
    });
    expect(run.core.find((c) => c.method === "adminGuard")?.input).toEqual({ externalIds: ["u-ada", "u-eve"] });
    expect(run.calls).toHaveLength(0);
    expect(run.audits).toHaveLength(1);
    expect(run.audits[0]).toMatchObject({ action: "freeipa.group.delete", outcome: "denied", reason: "remove_admin_first" });
    expect(await run.service.removeMember(admin, "g-staff", { kind: "group", externalId: "g-hidden" })).toMatchObject({
      ok: false,
      error: { code: "remove_admin_first" },
    });
  });

  test("a definite group_add refusal releases its reservation; an unavailable Core leaves a durable release", async () => {
    const run = fixture();
    run.state.rpcFailure = true;
    expect(await run.service.create(admin, { handle: "new" })).toMatchObject({ ok: false, error: { code: "directory_refused" } });
    expect(run.core.map((c) => c.method)).toEqual(["reserveHandle", "releaseHandle"]);
    expect((await readFacts()).version).toBe("0");
    run.state.failCore = true;
    await run.service.create(admin, { handle: "new" });
    expect(await sql`SELECT 1 FROM freeipa.core_pending WHERE kind = 'release_handle'`).toHaveLength(1);
    run.state.failCore = false;
    expect(await drainPending(run.source)).toMatchObject({ done: 1, remaining: 0 });
    run.state.rpcFailure = false;
    run.state.transportFailure = true;
    const releases = run.core.filter((c) => c.method === "releaseHandle").length;
    await run.service.create(admin, { handle: "uncertain" });
    expect(run.core.filter((c) => c.method === "releaseHandle")).toHaveLength(releases);
    expect(run.state.resyncs).toBeGreaterThan(0);
  });

  test("Core 503 and conflicts keep the membership row; only accepted delivery removes it", async () => {
    const run = fixture();
    run.state.failCore = true;
    expect(await run.service.addMember(admin, "g-staff", { kind: "user", externalId: "u-ivy" })).toMatchObject({
      ok: true,
      data: { pending: { people: 1, changes: 1, failures: ["account_source_unavailable"] } },
    });
    expect(run.audits.some((e) => e.action === "freeipa.group.core_pending")).toBe(true);
    expect(await drainPending(run.source)).toMatchObject({ attempted: 1, failed: 1, remaining: 1 });
    run.state.failCore = false;
    run.state.conflict = true;
    expect(await drainPending(run.source)).toMatchObject({ failed: 1, remaining: 1 });
    run.state.conflict = false;
    expect(await drainPending(run.source)).toMatchObject({ done: 1, remaining: 0 });
    expect(await pendingForGroup("g-staff")).toMatchObject({ people: 0, changes: 0, message: null });
  });

  test("delete removes the group, updates ancestors' flat memberships and delivers removeGroup; pending is readable after deletion", async () => {
    const run = fixture();
    run.state.failCore = true;
    expect(await run.service.access(admin, "g-dev")).toEqual({ ok: true, data: { grants: 2, apps: [{ id: "grids", manages: false }] } });
    expect(await run.service.remove(admin, "g-dev")).toMatchObject({ ok: true, data: { pending: { people: 1 } } });
    expect((await readFacts()).groups.some((g) => g.externalId === "g-dev")).toBe(false);
    expect(await run.service.pending(admin, "g-dev")).toMatchObject({ ok: true, data: { changes: 2 } });
    run.state.failCore = false;
    expect(await drainPending(run.source)).toMatchObject({ remaining: 0 });
    expect(run.core.find((c) => c.method === "setMemberships")?.input).toMatchObject({ externalId: "u-ada", groups: [] });
    expect(run.core.find((c) => c.method === "removeGroup")?.input).toMatchObject({ externalId: "g-dev" });
  });

  test("private groups and inner RPC membership failures leave facts untouched", async () => {
    const run = fixture();
    await sql`UPDATE freeipa.directory_groups SET private_group = true WHERE external_id = 'g-staff'`;
    expect(await run.service.get(admin, "g-staff")).toMatchObject({ ok: true, data: { group: { privateGroup: true }, canManage: false } });
    expect(await run.service.update(admin, "g-staff", { description: "denied" })).toMatchObject({
      ok: false,
      error: { code: "directory_refused" },
    });
    expect(run.calls).toHaveLength(0);
    await sql`UPDATE freeipa.directory_groups SET private_group = false WHERE external_id = 'g-staff'`;
    run.state.privateGroup = true;
    expect(await run.service.update(admin, "g-staff", { description: "denied" })).toMatchObject({
      ok: false,
      error: { code: "directory_refused" },
    });
    expect(run.calls.map((c) => c.method)).toEqual(["group_show"]);
    run.state.privateGroup = false;
    run.state.memberFailure = true;
    expect(await run.service.addMember(admin, "g-staff", { kind: "user", externalId: "u-eve" })).toMatchObject({
      ok: false,
      error: { message: "Insufficient access" },
    });
    expect((await readFacts()).version).toBe("0");
  });

  test("not_owner, incomplete facts and mixed Core generations refuse before any RPC", async () => {
    const run = fixture();
    run.state.owned = false;
    expect(await run.service.makePosix(admin, "g-dev")).toMatchObject({ ok: false, error: { code: "not_owner" } });
    run.state.owned = true;
    run.state.afterGeneration = true;
    expect(await run.service.addMember(manager, "g-staff", { kind: "user", externalId: "u-ivy" })).toMatchObject({
      ok: false,
      error: { code: "facts_unavailable" },
    });
    run.state.afterGeneration = false;
    run.state.generation = 42;
    await sql`UPDATE freeipa.directory_state SET accounts_ready = false`;
    expect(await run.service.makePosix(admin, "g-dev")).toMatchObject({ ok: false, error: { code: "facts_unavailable" } });
    expect(run.calls).toHaveLength(0);
  });

  test("a write holds no fact-table lock across RPC, and a full sync cannot replace facts changed since its read", async () => {
    const run = fixture();
    const version = await directoryVersion();
    run.state.failCore = true;
    run.state.hook = async () => {
      await sql.begin((tx) => tx`SELECT 1 FROM freeipa.directory_state FOR UPDATE NOWAIT`);
    };
    expect(await run.service.addMember(admin, "g-staff", { kind: "user", externalId: "u-ivy" })).toMatchObject({ ok: true });
    expect(await storeSyncFacts(43, { accounts, identities: [], groups: [], memberships: [], directory }, version)).toBe(false);
    expect((await readFacts()).memberUsers).toContainEqual({ group: "g-staff", member: "u-ivy" });
    expect((await readFacts()).syncDue).toBe(true);
    await sql`INSERT INTO freeipa.core_pending (kind, external_id, group_ids, observed_at, payload)
      VALUES ('release_handle', 'unused', ARRAY['unused'], '2031-02-01T00:00:00Z', '{}'::jsonb)`;
    expect(await sql`SELECT 1 FROM freeipa.core_pending WHERE kind = 'account'`).toHaveLength(1);
    // A replacement sync read at the new version is allowed to reopen the gates.
    expect(await storeSyncFacts(44, { accounts, identities: [], groups: [], memberships: [], directory }, await directoryVersion())).toBe(
      true,
    );
    expect((await readFacts()).syncDue).toBe(false);
    expect(await sql<{ kind: string }[]>`SELECT kind FROM freeipa.core_pending`).toEqual([{ kind: "release_handle" }]);
  });

  test("a concurrent local commit and an admin change after RPC are audited and request a replacement sync", async () => {
    const run = fixture();
    run.state.guard = [{ externalId: "u-ada", handle: "ada", displayName: null }];
    run.state.postGuard = true;
    run.state.hook = async () => {
      await sql`UPDATE freeipa.directory_state SET version = version + 1`;
    };
    expect(await run.service.removeMember(admin, "g-staff", { kind: "group", externalId: "g-dev" })).toMatchObject({
      ok: true,
      data: { warning: expect.any(String) },
    });
    expect((await readFacts()).syncDue).toBe(true);
    expect(run.state.resyncs).toBe(1);
    expect(run.audits.some((e) => e.action === "freeipa.group.admin_race")).toBe(true);
  });

  test("two admins changing different groups at once keep the gates open; a shared group, account or related group still races", async () => {
    // A runs its change and, while FreeIPA answers it, B completes another one.
    const race = async (
      a: (run: ReturnType<typeof fixture>) => Promise<unknown>,
      b: (run: ReturnType<typeof fixture>) => Promise<unknown>,
    ) => {
      await sql`TRUNCATE freeipa.directory_groups, freeipa.directory_accounts, freeipa.linux_identities,
        freeipa.linux_identity_state, freeipa.directory_state, freeipa.unix_groups, freeipa.core_pending CASCADE`.simple();
      await seed();
      const [first, second] = [fixture(), fixture()];
      first.state.hook = async () => {
        first.state.hook = null;
        expect(await b(second)).toMatchObject({ ok: true });
      };
      expect(await a(first)).toMatchObject({ ok: true });
      const facts = await readFacts();
      return { syncDue: facts.syncDue, raced: first.audits.some((e) => e.action === "freeipa.group.directory_race"), facts };
    };
    const user = (handle: string): Relation => ({ kind: "user", externalId: `u-${handle}` });

    const apart = await race(
      (run) => run.service.addMember(admin, "g-dev", user("ivy")),
      (run) => run.service.addMember(admin, "g-leads", user("eve")),
    );
    expect(apart).toMatchObject({ syncDue: false, raced: false });
    expect(apart.facts.memberUsers).toEqual(
      expect.arrayContaining([
        { group: "g-dev", member: "u-ivy" },
        { group: "g-leads", member: "u-eve" },
      ]),
    );
    expect(
      await race(
        (run) => run.service.addMember(admin, "g-dev", user("ivy")),
        (run) => run.service.addMember(admin, "g-dev", user("eve")),
      ),
    ).toMatchObject({ syncDue: true, raced: true });
    expect(
      await race(
        (run) => run.service.addMember(admin, "g-dev", user("eve")),
        (run) => run.service.addMember(admin, "g-leads", user("eve")),
      ),
    ).toMatchObject({ syncDue: true, raced: true });
    // A nests staff into leads while B adds ivy to dev beneath staff: ivy is an account both reach.
    expect(
      await race(
        (run) => run.service.addMember(admin, "g-leads", { kind: "group", externalId: "g-staff" }),
        (run) => run.service.addMember(admin, "g-dev", user("ivy")),
      ),
    ).toMatchObject({ syncDue: true, raced: true });
    // A full sync stored after B's commit resets B's stamps; A, read before B, still races.
    expect(
      await race(
        (run) => run.service.removeMember(admin, "g-dev", user("ada")),
        async (run) => {
          const added = await run.service.addMember(admin, "g-dev", user("eve"));
          expect(await seed(43, await directoryVersion())).toBe(true);
          return added;
        },
      ),
    ).toMatchObject({ syncDue: true, raced: true });
    // B deletes the group A nests: A keeps no edge to a missing group and asks for a replacement sync.
    const gone = await race(
      (run) => run.service.addMember(admin, "g-leads", { kind: "group", externalId: "g-dev" }),
      (run) => run.service.remove(admin, "g-dev"),
    );
    expect(gone).toMatchObject({ syncDue: true });
    expect(gone.facts.memberGroups).not.toContainEqual({ group: "g-leads", member: "g-dev" });
  });

  test("pending delivery waits for the replacement snapshot while directory races close the gates", async () => {
    const run = fixture();
    run.state.failCore = true;
    await run.service.addMember(admin, "g-staff", { kind: "user", externalId: "u-ivy" });
    run.state.failCore = false;
    await sql`UPDATE freeipa.directory_state SET sync_due = true`;
    const delivered = run.core.filter((c) => c.method === "setMemberships").length;
    expect(await drainPending(run.source)).toMatchObject({ attempted: 0, remaining: 1 });
    expect(run.core.filter((c) => c.method === "setMemberships")).toHaveLength(delivered);
    await seed(); // a complete replacement snapshot settles these older rows
    expect(await drainPending(run.source)).toMatchObject({ done: 0, remaining: 0 });
  });

  test("pending batches continue past one poisoned row before retrying it", async () => {
    const run = fixture();
    const original = run.source.removeGroup;
    run.source.removeGroup = async (input) =>
      SourceGroupRemoveInputSchema.parse(input).externalId === "g-000" ? unavailable() : original(input);
    for (let n = 0; n < PENDING_BATCH_SIZE * 2 + 1; n++) {
      const externalId = `g-${String(n).padStart(3, "0")}`;
      await sql`INSERT INTO freeipa.core_pending (kind, external_id, group_ids, observed_at, payload)
        VALUES ('remove_group', ${externalId}, ARRAY['g-staff'], '2031-02-01T00:00:00Z',
          ${JSON.stringify({ externalId, observedAt: "2031-02-01T00:00:00Z" })}::text::jsonb)`;
    }
    let runResult = await drainPending(run.source);
    expect(runResult).toMatchObject({ failed: 1, done: PENDING_BATCH_SIZE - 1 });
    expect(pendingDecision(runResult)).toBe("submit");
    do {
      runResult = await drainPending(run.source);
    } while (pendingDecision(runResult) === "submit");
    expect(pendingDecision(runResult)).toBe("retry");
    expect(await sql<{ external_id: string }[]>`SELECT external_id FROM freeipa.core_pending`).toEqual([{ external_id: "g-000" }]);
    await sql`UPDATE freeipa.directory_state SET sync_due = true`;
    expect(pendingDecision(await drainPending(run.source))).toBe("hold");
  });

  test("adding a member beneath an administrator group requests full sync and queues memberships without account fields", async () => {
    const run = fixture();
    run.state.scope.adminGroups = ["staff"];
    const result = await run.service.addMember(admin, "g-dev", { kind: "user", externalId: "u-ivy" });
    expect(result).toMatchObject({ ok: true, data: { pending: { people: 1 } } });
    expect(run.state.resyncs).toBe(1);
    expect((await readFacts()).syncDue).toBe(true);
    const [row] = await sql<{ payload: unknown }[]>`SELECT payload FROM freeipa.core_pending WHERE kind = 'account'`;
    expect(row?.payload).toMatchObject({ externalId: "u-ivy", groups: ["g-dev", "g-leads", "g-staff"] });
    expect(row?.payload).not.toHaveProperty("account");
    expect(run.core.some((call) => call.method === "setMemberships")).toBe(false);
  });

  test("uncertain RPCs and an exception after RPC close group and drive gates before resync", async () => {
    const run = fixture();
    run.state.transportFailure = true;
    expect(await run.service.addMember(admin, "g-staff", { kind: "user", externalId: "u-ivy" })).toMatchObject({
      ok: false,
      error: { code: "directory_unavailable" },
    });
    expect((await readFacts()).syncDue).toBe(true);
    expect(run.state.resyncs).toBe(1);
    expect((await groupMembers("g-staff")).generation).toBeNull();
    expect((await readUnixIdentity("u-ada"))?.generation).toBeNull();
    await seed();
    run.state.transportFailure = false;
    const failed = createGroupService({
      source: run.source,
      scope: async () => run.state.scope,
      directory: async (_change, target) => {
        if (!target) throw new Error("missing target");
        return { ok: true, group: target };
      },
      commit: async () => {
        throw new Error("local commit failed after RPC");
      },
      audit: async () => {},
      resync: async () => {
        expect((await readFacts()).syncDue).toBe(true);
      },
    });
    expect(await failed.addMember(admin, "g-staff", { kind: "user", externalId: "u-ivy" })).toMatchObject({
      ok: false,
      error: { code: "unavailable" },
    });
    expect((await readFacts()).syncDue).toBe(true);
  });

  test("one run takes at most its batch and rotates failures behind unattempted rows", async () => {
    const run = fixture();
    run.state.failCore = true;
    for (let n = 0; n < PENDING_BATCH_SIZE + 1; n++)
      await sql`INSERT INTO freeipa.core_pending (kind, external_id, group_ids, observed_at, payload)
      VALUES ('remove_group', ${`g-${n}`}, ARRAY['g-staff'], '2031-02-01T00:00:00Z', ${JSON.stringify({ externalId: `g-${n}`, observedAt: "2031-02-01T00:00:00Z" })}::text::jsonb)`;
    expect(await drainPending(run.source)).toMatchObject({
      attempted: PENDING_BATCH_SIZE,
      failed: PENDING_BATCH_SIZE,
      remaining: PENDING_BATCH_SIZE + 1,
    });
    expect(await sql`SELECT 1 FROM freeipa.core_pending WHERE attempted_at IS NULL`).toHaveLength(1);
    await drainPending(run.source, 1);
    expect(await sql`SELECT 1 FROM freeipa.core_pending WHERE attempted_at IS NULL`).toHaveLength(0);
  });

  test("a removal that reaches more people than one guard call carries asks in pieces before and after its RPC", async () => {
    const run = fixture();
    // 3,000 nested directory users, most of them outside the synchronized scope, as in a large real group.
    const rows = Array.from({ length: 3000 }, (_, n) => ({ group_external_id: "g-dev", account_external_id: `u-bulk-${n}` }));
    await sql`INSERT INTO freeipa.directory_member_users ${sql(rows)}`;
    const pieces = () =>
      run.core.filter((call) => call.method === "adminGuard").map((call) => (call.input as { externalIds: string[] }).externalIds.length);
    // An administrator only the last piece contains still stops the change before FreeIPA is asked.
    const original = run.source.adminGuard;
    run.source.adminGuard = async (input) => {
      const answer = await original(input);
      const { externalIds } = input as { externalIds: string[] };
      return externalIds.includes("u-eve")
        ? { ok: true, data: { outcome: "remove_admin_first", accounts: [{ externalId: "u-eve", handle: "eve", displayName: null }] } }
        : answer;
    };
    expect(await run.service.remove(admin, "g-staff")).toMatchObject({
      ok: false,
      error: { code: "remove_admin_first", accounts: [{ externalId: "u-eve", handle: "eve", displayName: null }] },
    });
    expect(run.calls).toHaveLength(0);
    // 3,000 nested people plus ada and eve: pieces of at most ACCOUNT_SOURCE_LIMITS.accounts.
    expect(pieces()).toEqual([2000, 1002]);
    // A later piece that cannot answer stops the change before FreeIPA as well.
    run.source.adminGuard = async (input) =>
      (input as { externalIds: string[] }).externalIds.includes("u-eve") ? unavailable() : original(input);
    expect(await run.service.remove(admin, "g-staff")).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(run.calls).toHaveLength(0);
    run.source.adminGuard = original;
    run.core.length = 0;
    expect(await run.service.remove(admin, "g-staff")).toMatchObject({ ok: true });
    expect(pieces()).toEqual([2000, 1002, 2000, 1002]);
    expect(run.calls.some((call) => call.method === "group_del")).toBe(true);
  });

  test("adding a member that would bring the synchronized scope above one synchronization's accounts is refused before FreeIPA", async () => {
    const run = fixture();
    run.state.scope.baseGroups = ["staff"];
    await sql`INSERT INTO freeipa.directory_groups (external_id, handle, description, gid_number, excluded)
      VALUES ('g-crowd', 'crowd', NULL, NULL, false), ('g-fits', 'fits', NULL, NULL, false)`;
    const crowd = (group: string, size: number) =>
      Array.from({ length: size }, (_, n) => ({ group_external_id: group, account_external_id: `u-${group}-${n}` }));
    // ada, eve and ivy are synchronized already.
    await sql`INSERT INTO freeipa.directory_member_users ${sql([
      ...crowd("g-crowd", ACCOUNT_SOURCE_LIMITS.accounts - 2),
      ...crowd("g-fits", ACCOUNT_SOURCE_LIMITS.accounts - 3),
    ])}`;
    expect(await run.service.addMember(admin, "g-staff", { kind: "group", externalId: "g-crowd" })).toMatchObject({
      ok: false,
      error: { code: "directory_limit" },
    });
    expect(run.calls).toHaveLength(0);
    expect(await run.service.addMember(admin, "g-staff", { kind: "group", externalId: "g-fits" })).toMatchObject({ ok: true });
  });

  test("a group of 2,340 people nests, un-nests and is deleted when it stays out of the synchronized scope", async () => {
    const run = fixture();
    run.state.scope.baseGroups = ["staff"];
    await sql`INSERT INTO freeipa.directory_groups (external_id, handle, description, gid_number, excluded)
      VALUES ('g-crowd', 'crowd', NULL, NULL, false)`;
    await sql`INSERT INTO freeipa.directory_member_users ${sql(
      Array.from({ length: 2340 }, (_, n) => ({ group_external_id: "g-crowd", account_external_id: `u-crowd-${n}` })),
    )}`;
    // leads is outside the scope: nesting crowd there brings nobody into it.
    expect(await run.service.addMember(admin, "g-leads", { kind: "group", externalId: "g-crowd" })).toMatchObject({ ok: true });
    expect(await run.service.removeMember(admin, "g-leads", { kind: "group", externalId: "g-crowd" })).toMatchObject({ ok: true });
    expect(await run.service.remove(admin, "g-crowd")).toMatchObject({ ok: true });
    expect(run.calls.map((call) => call.method).filter((method) => !method.endsWith("_show"))).toEqual([
      "group_add_member",
      "group_remove_member",
      "group_del",
    ]);
  });

  test("an accepted old delivery never deletes a row a newer write replaced while Core answered", async () => {
    const run = fixture();
    run.state.failCore = true;
    await run.service.addMember(admin, "g-staff", { kind: "user", externalId: "u-ivy" });
    run.state.failCore = false;
    const original = run.source.setMemberships;
    run.source.setMemberships = async (input) => {
      await sql`UPDATE freeipa.core_pending SET revision = gen_random_uuid() WHERE kind = 'account'`;
      return original(input);
    };
    expect(await drainPending(run.source)).toMatchObject({ remaining: 1 });
    run.source.setMemberships = original;
    expect(await drainPending(run.source)).toMatchObject({ remaining: 0 });
  });

  test("S3: group facts carry each account's name, never its whole snapshot; an empty name is none", async () => {
    await sql`UPDATE freeipa.directory_accounts SET snapshot = snapshot || '{"displayName":""}'::jsonb WHERE external_id = 'u-eve'`;
    expect((await readFacts()).accounts).toEqual([
      { externalId: "u-ada", displayName: "ada Example" },
      { externalId: "u-eve", displayName: null },
      { externalId: "u-ivy", displayName: "ivy Example" },
    ]);
  });

  test("S4: a change that reaches the most people one change admits queues them in one statement, at the cost of a change for one person", async () => {
    const people = Array.from({ length: ACCOUNT_SOURCE_LIMITS.accounts }, (_, n) => person(`bulk${String(n).padStart(4, "0")}`));
    await sql`INSERT INTO freeipa.directory_groups (external_id, handle, description, gid_number, excluded)
      VALUES ('g-crew', 'crew', NULL, NULL, false), ('g-solo', 'solo', NULL, NULL, false)`;
    await sql`INSERT INTO freeipa.directory_accounts (external_id, snapshot)
      SELECT entry->>'externalId', entry FROM jsonb_array_elements(${JSON.stringify(people)}::text::jsonb) AS entry`;
    await sql`INSERT INTO freeipa.directory_member_users ${sql([
      { group_external_id: "g-solo", account_external_id: "u-eve" },
      ...people.map((p) => ({ group_external_id: "g-crew", account_external_id: p.externalId })),
    ])}`;
    const scope: SnapshotScope = { baseGroups: [], realmGroups: [], excludedGroups: [], adminGroups: [] };
    const meter = await meterSql();
    const commit = async (member: Relation, observedAt: string) => {
      const facts = await readFacts();
      const staff = facts.groups.find((g) => g.externalId === "g-staff");
      if (!staff) throw new Error("The seed lost g-staff.");
      return meter.during(() => commitChange(facts, { operation: "member_add", id: "g-staff", member }, staff, observedAt, scope));
    };
    try {
      const one = await commit({ kind: "group", externalId: "g-solo" }, "2031-03-01T00:00:00.000001Z");
      const many = await commit({ kind: "group", externalId: "g-crew" }, "2031-03-01T00:00:00.000002Z");
      expect(many).toEqual(one);
      expect(many.filter((statement) => statement.includes("core_pending"))).toHaveLength(1);
    } finally {
      await meter.close();
    }
    const rows = await sql<{ external_id: string; group_ids: string[]; payload: unknown }[]>`SELECT external_id, group_ids, payload
      FROM freeipa.core_pending WHERE kind = 'account' ORDER BY external_id`;
    expect(rows).toHaveLength(ACCOUNT_SOURCE_LIMITS.accounts + 1);
    expect(rows[0]).toEqual({
      external_id: "u-bulk0000",
      group_ids: ["g-staff"],
      payload: { observedAt: "2031-03-01T00:00:00.000002Z", externalId: "u-bulk0000", groups: ["g-crew", "g-staff"] },
    });
    // eve's excluded group bridges nothing and is never listed.
    expect(rows.at(-1)).toMatchObject({ external_id: "u-eve", payload: { groups: ["g-solo", "g-staff"] } });
  });

  test("a group's open changes are found through the group index, not by reading the whole queue", async () => {
    await sql`INSERT INTO freeipa.core_pending (kind, external_id, group_ids, observed_at, payload)
      SELECT CASE WHEN n % 4 = 0 THEN 'group' ELSE 'account' END, 'e-' || n, ARRAY['g-' || (n % 500), 'g-all'],
        '2031-02-01T00:00:00Z', '{}'::jsonb
      FROM generate_series(1, 5000) AS n`;
    await sql`ANALYZE freeipa.core_pending`;
    expect(await pendingForGroup("g-7")).toMatchObject({ people: 10, changes: 10 });
    expect(await pendingForGroup("g-8")).toMatchObject({ people: 0, changes: 10 });
    expect(await pendingForGroup("g-all")).toMatchObject({ changes: 5000 });
    expect(await pendingForGroup("g-none")).toMatchObject({ changes: 0, message: null });
    // The planner may take the index: with sequential scans off, the lookup the screens run must reach it.
    const plan = await sql.begin(async (tx) => {
      await tx`SET LOCAL enable_seqscan = off`;
      const rows = await tx<{ "QUERY PLAN": string }[]>`EXPLAIN ${pendingOfGroup(tx, "g-7")}`;
      return rows.map((row) => row["QUERY PLAN"]).join("\n");
    });
    expect(plan).toContain("idx_freeipa_core_pending_groups");
    const chosen = await sql<{ "QUERY PLAN": string }[]>`EXPLAIN ${pendingOfGroup(sql, "g-7")}`;
    console.log(`CORE-PENDING-PLAN ${chosen.map((row) => row["QUERY PLAN"].trim()).join(" | ")}`);
  });
});
