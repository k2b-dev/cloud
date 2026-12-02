import { afterAll, afterEach, beforeAll, beforeEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, useFreshDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { transitionIpaUserToLocal } from "../accounts/switching";
import { switchProvider } from "../accounts/users";
import { session } from "../session";
import { loadCurrentUser } from "../session/user";
import * as settings from "../settings";
import * as groups from "./groups";
import { deleteUser, demoteToGuest } from "./users";

const config = {
  "freeipa.enable": true,
  "freeipa.url": "ipa.example.test",
  "freeipa.service_user": "fixture",
  "freeipa.service_password": "fictional",
  "freeipa.groups.base_sync": ["cloud"],
  "freeipa.groups.admin": ["reviewers"],
  "freeipa.groups.base_ipa_realm": ["people"],
};
const success = (result: unknown) => ({ id: 0, error: null, result: { result } });
const now = new Date("2026-12-02T12:00:00Z");

suiteFor("database", "valkey")("FreeIPA group mutations refresh the effective projection", () => {
  let database: Awaited<ReturnType<typeof useFreshDatabase>>;
  let userId: string;
  let groupId: string;
  let effectiveGroups: string[];
  let readFailure: "rpc" | "throw" | "empty" | "malformed" | "identity" | "entry" | null;
  let mutationFailure: boolean;
  let memberFailure: boolean;
  const failure = { id: 0, result: null, error: { code: 4301, name: "ACIError", message: "fixture failure", kind: "rpc" as const } };
  beforeAll(async () => {
    database = await useFreshDatabase("ipa_group_projection");
  });
  for (const name of ["settings", "auth", "audit", "logging", "events", "rail-preferences", "rail-shortcuts"]) {
    beforeAll(async () => {
      const path = `../../../../core/src/migrate/core/${name}.ts`;
      await (await import(path)).migrate();
    });
  }
  beforeEach(async () => {
    setSystemTime(now);
    for (const [key, value] of Object.entries(config)) await settings.set(key, value);
    userId = (await sql`INSERT INTO auth.users(uid,provider,profile) VALUES('ada','ipa','user') RETURNING id`)[0]!.id;
    groupId = (await sql`INSERT INTO auth.groups(cn,name,provider) VALUES('reviewers','reviewers','ipa') RETURNING id`)[0]!.id;
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${userId}::uuid,${groupId}::uuid)`;
    await sql`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name)
      VALUES(${userId}::uuid,'reviewers'),(${userId}::uuid,'people')`;
    effectiveGroups = ["people"];
    readFailure = null;
    mutationFailure = false;
    memberFailure = false;
    spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fixture-session");
    spyOn(session, "revokeAllForUser").mockResolvedValue(0);
    spyOn(freeipa.client, "call").mockImplementation(async ({ method }) => {
      if (memberFailure && ["group_remove_member", "group_add_member"].includes(method))
        return {
          id: 0,
          error: null,
          result: { completed: 0, failed: { member: { user: [["ada", "fixture member rejection"]] } }, result: {} },
        };
      if (["group_remove_member", "group_add_member", "group_del", "user_del"].includes(method))
        return mutationFailure ? failure : success({});
      if (method === "user_show") {
        if (readFailure === "rpc") return failure;
        if (readFailure === "throw") throw new Error("fixture unavailable");
        if (readFailure === "empty") return success(null);
        if (readFailure === "malformed") return success({ uid: ["ada"], memberof_group: "reviewers" });
        if (readFailure === "identity") return success({ uid: ["another-person"], memberof_group: ["reviewers"] });
        if (readFailure === "entry") return success({ uid: ["ada"], ipauniqueid: ["another-entry"], memberof_group: ["reviewers"] });
        return success({ uid: ["ada"], memberof_group: effectiveGroups.slice(0, 1), memberofindirect_group: effectiveGroups.slice(1) });
      }
      throw new Error(`Unexpected FreeIPA call ${method}`);
    });
  });
  afterEach(async () => {
    mock.restore();
    setSystemTime();
    await sql`DELETE FROM auth.users`;
    await sql`DELETE FROM auth.groups WHERE provider='ipa'`;
  });
  afterAll(async () => database?.drop());

  test("removing a direct admin membership changes the next admin answer with one read", async () => {
    expect((await loadCurrentUser({ userId, groupsAdmin: ["reviewers"] }))?.roles).toContain("admin");
    expect(await groups.removeMember({ ipaSession: "fixture-session", id: groupId, user: userId })).toEqual({ ok: true, data: undefined });
    const meter = await meterSql();
    try {
      const statements = await meter.during(async () => {
        expect((await loadCurrentUser({ userId, groupsAdmin: ["reviewers"] }))?.roles).not.toContain("admin");
      });
      expect(statements).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });

  test("a fresh read preserves memberships through groups missing from the display mirror", async () => {
    effectiveGroups = ["people", "unmirrored-parent"];
    expect((await groups.removeMember({ ipaSession: "fixture-session", id: groupId, user: userId })).ok).toBe(true);
    expect(
      (
        await sql<
          { group_name: string }[]
        >`SELECT group_name FROM auth.ipa_user_effective_groups WHERE user_id=${userId}::uuid ORDER BY group_name`
      ).map((row) => row.group_name),
    ).toEqual(["people", "unmirrored-parent"]);
  });

  test("adding membership replaces a nonempty projection and promotes the profile at once", async () => {
    await sql`DELETE FROM auth.user_groups_v2`;
    await sql`DELETE FROM auth.ipa_user_effective_groups WHERE group_name='reviewers'`;
    await sql`UPDATE auth.users SET profile='guest' WHERE id=${userId}::uuid`;
    effectiveGroups = ["people", "reviewers"];
    expect((await groups.addMember({ ipaSession: "fixture-session", id: groupId, user: userId })).ok).toBe(true);
    expect(await loadCurrentUser({ userId, groupsAdmin: ["reviewers"] })).toMatchObject({
      profile: "user",
      roles: expect.arrayContaining(["admin"]),
    });
  });

  test("an authoritative empty result stays empty despite remaining mirror memberships", async () => {
    const childId = (await sql`INSERT INTO auth.groups(cn,name,provider) VALUES('team','team','ipa') RETURNING id`)[0]!.id;
    await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${groupId}::uuid,${childId}::uuid)`;
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${userId}::uuid,${childId}::uuid)`;
    effectiveGroups = [];
    expect((await groups.removeMember({ ipaSession: "fixture-session", id: groupId, group: childId })).ok).toBe(true);
    expect(await sql`SELECT * FROM auth.ipa_user_effective_groups WHERE user_id=${userId}::uuid`).toHaveLength(0);
    const user = await loadCurrentUser({ userId, groupsAdmin: ["reviewers"] });
    expect(user?.profile).toBe("guest");
    expect(user?.roles).not.toContain("admin");
  });

  for (const operation of ["remove", "add", "delete"] as const) {
    test(`${operation} nested group refreshes descendants and users known only to the projection`, async () => {
      const childId = (await sql`INSERT INTO auth.groups(cn,name,provider) VALUES('team','team','ipa') RETURNING id`)[0]!.id;
      const leafId = (await sql`INSERT INTO auth.groups(cn,name,provider) VALUES('leaf','leaf','ipa') RETURNING id`)[0]!.id;
      const otherId = (await sql`INSERT INTO auth.users(uid,provider,profile) VALUES('grace','ipa','user') RETURNING id`)[0]!.id;
      await sql`DELETE FROM auth.user_groups_v2`;
      await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${childId}::uuid,${leafId}::uuid)`;
      if (operation !== "add")
        await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${groupId}::uuid,${childId}::uuid)`;
      await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${userId}::uuid,${leafId}::uuid)`;
      await sql`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name)
        VALUES(${otherId}::uuid,'reviewers'),(${otherId}::uuid,'team')`;
      if (operation === "add") await sql`DELETE FROM auth.ipa_user_effective_groups WHERE group_name='reviewers'`;
      effectiveGroups = operation === "add" ? ["people", "reviewers"] : ["people"];
      spyOn(freeipa.client, "call").mockImplementation(async ({ method, args }) => {
        if (method === "user_show") return success({ uid: [args?.[0]], memberof_group: effectiveGroups });
        return success({});
      });
      const result =
        operation === "delete"
          ? await groups.del({ ipaSession: "fixture-session", id: groupId })
          : await groups[operation === "add" ? "addMember" : "removeMember"]({
              ipaSession: "fixture-session",
              id: groupId,
              group: childId,
            });
      expect(result.ok).toBe(true);
      for (const id of [userId, otherId]) {
        const user = await loadCurrentUser({ userId: id, groupsAdmin: ["reviewers"] });
        expect(user?.roles.includes("admin")).toBe(operation === "add");
      }
    });
  }

  test.each(["rpc", "throw", "empty", "malformed", "identity", "entry"] as const)(
    "a failed %s read leaves no old groups or full profile",
    async (kind) => {
      readFailure = kind;
      if (kind === "entry")
        await sql`INSERT INTO auth.user_ipa_data(user_id,ipa_entry_id) VALUES(${userId}::uuid,'ipauniqueid:original-entry')`;
      expect(await groups.removeMember({ ipaSession: "fixture-session", id: groupId, user: userId })).toMatchObject({
        ok: false,
        status: 502,
      });
      expect(await sql`SELECT * FROM auth.ipa_user_effective_groups WHERE user_id=${userId}::uuid`).toHaveLength(0);
      const user = await loadCurrentUser({ userId, groupsAdmin: ["reviewers"] });
      expect(user?.profile).toBe("guest");
      expect(user?.roles).not.toContain("admin");
    },
  );

  test("failure to establish the service session also clears every affected account", async () => {
    const otherId = (await sql`INSERT INTO auth.users(uid,provider,profile) VALUES('grace','ipa','user') RETURNING id`)[0]!.id;
    await sql`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name) VALUES(${otherId}::uuid,'reviewers')`;
    spyOn(freeipa.session, "getServiceSession").mockRejectedValue(new Error("fixture session unavailable"));
    expect(await groups.del({ ipaSession: "fixture-session", id: groupId })).toMatchObject({ ok: false, status: 502 });
    expect(await sql`SELECT * FROM auth.ipa_user_effective_groups`).toHaveLength(0);
    expect((await sql<{ profile: string }[]>`SELECT profile FROM auth.users`).map((row) => row.profile)).toEqual(["guest", "guest"]);
  });

  test("a failed user read does not skip other affected accounts or leave their previous groups", async () => {
    const otherId = (await sql`INSERT INTO auth.users(uid,provider,profile) VALUES('grace','ipa','user') RETURNING id`)[0]!.id;
    await sql`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name) VALUES(${otherId}::uuid,'reviewers')`;
    let reads = 0;
    spyOn(freeipa.client, "call").mockImplementation(async ({ method, args }) => {
      if (method !== "user_show") return success({});
      // All affected users lose the old projection before the first network read.
      if (reads++ === 0) expect(await sql`SELECT * FROM auth.ipa_user_effective_groups`).toHaveLength(0);
      return args?.[0] === "ada" ? failure : success({ uid: ["grace"], memberof_group: ["people"] });
    });
    expect(await groups.del({ ipaSession: "fixture-session", id: groupId })).toMatchObject({ ok: false, status: 502 });
    expect(reads).toBe(2);
    expect((await loadCurrentUser({ userId, groupsAdmin: ["reviewers"] }))?.profile).toBe("guest");
    expect((await loadCurrentUser({ userId: otherId, groupsAdmin: ["reviewers"] }))?.profile).toBe("user");
    expect(await sql`SELECT * FROM auth.ipa_user_effective_groups WHERE group_name='reviewers'`).toHaveLength(0);
  });

  test("a rejected upstream mutation preserves the stored membership and profile", async () => {
    mutationFailure = true;
    expect((await groups.removeMember({ ipaSession: "fixture-session", id: groupId, user: userId })).ok).toBe(false);
    expect((await loadCurrentUser({ userId, groupsAdmin: ["reviewers"] }))?.roles).toContain("admin");
    expect(await sql`SELECT * FROM auth.user_groups_v2 WHERE user_id=${userId}::uuid`).toHaveLength(1);
  });

  test.each(["addMember", "removeMember"] as const)("%s preserves the mirror after an upstream per-member rejection", async (method) => {
    memberFailure = true;
    if (method === "addMember") await sql`DELETE FROM auth.user_groups_v2`;
    expect(await groups[method]({ ipaSession: "fixture-session", id: groupId, user: userId })).toMatchObject({
      ok: false,
      status: 400,
      error: "fixture member rejection",
    });
    expect(await sql`SELECT * FROM auth.user_groups_v2 WHERE user_id=${userId}::uuid`).toHaveLength(method === "addMember" ? 0 : 1);
    expect((await loadCurrentUser({ userId, groupsAdmin: ["reviewers"] }))?.roles).toContain("admin");
  });

  test.each(["manual demotion", "provider switch", "lifecycle transition", "account deletion"])(
    "%s clears all effective IPA groups",
    async (path) => {
      const actor = { userId, uid: "ada" };
      const result =
        path === "manual demotion"
          ? await demoteToGuest({ id: userId, ipaSession: "fixture-session", actor })
          : path === "provider switch"
            ? await switchProvider({ id: userId, provider: "local" })
            : path === "account deletion"
              ? await deleteUser({ id: userId, ipaSession: "fixture-session", actor })
              : await sql.begin((tx) => transitionIpaUserToLocal({ userId, targetProfile: "guest", accountExpires: null, db: tx }));
      if (result) expect(result.ok).toBe(true);
      expect(await sql`SELECT * FROM auth.ipa_user_effective_groups WHERE user_id=${userId}::uuid`).toHaveLength(0);
    },
  );

  for (const method of ["addMember", "removeMember"] as const) {
    test.each(["user", "group"] as const)(`${method} refreshes the successful side when the %s member is rejected`, async (rejected) => {
      const childId = (await sql`INSERT INTO auth.groups(cn,name,provider) VALUES('team','team','ipa') RETURNING id`)[0]!.id;
      const otherId = (await sql`INSERT INTO auth.users(uid,provider,profile) VALUES('grace','ipa','user') RETURNING id`)[0]!.id;
      await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${otherId}::uuid,${childId}::uuid)`;
      if (method === "removeMember") {
        await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${groupId}::uuid,${childId}::uuid)`;
        await sql`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name) VALUES(${otherId}::uuid,'reviewers')`;
      } else {
        await sql`DELETE FROM auth.user_groups_v2 WHERE user_id=${userId}::uuid`;
        await sql`DELETE FROM auth.ipa_user_effective_groups WHERE group_name='reviewers'`;
      }
      const isAdmin = (kind: "user" | "group") => (method === "removeMember" ? rejected === kind : rejected !== kind);
      spyOn(freeipa.client, "call").mockImplementation(async ({ method: rpcMethod, args }) => {
        if (rpcMethod === "user_show") {
          const uid = args?.[0];
          return success({ uid: [uid], memberof_group: ["people", ...(isAdmin(uid === "ada" ? "user" : "group") ? ["reviewers"] : [])] });
        }
        return {
          id: 0,
          error: null,
          result: { completed: 1, failed: { member: { [rejected]: [[rejected, "fixture member rejection"]] } }, result: {} },
        };
      });
      expect(await groups[method]({ ipaSession: "fixture-session", id: groupId, user: userId, group: childId })).toMatchObject({
        ok: false,
        status: 400,
      });
      expect((await loadCurrentUser({ userId, groupsAdmin: ["reviewers"] }))?.roles.includes("admin")).toBe(isAdmin("user"));
      expect((await loadCurrentUser({ userId: otherId, groupsAdmin: ["reviewers"] }))?.roles.includes("admin")).toBe(isAdmin("group"));
    });
  }
});
