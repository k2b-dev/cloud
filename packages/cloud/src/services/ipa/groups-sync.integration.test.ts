import { afterAll, afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { lifecycleJobs } from "../account-lifecycle/scheduler";
import { transitionIpaUserToLocal } from "../accounts/switching";
import { switchProvider } from "../accounts/users";
import { session } from "../session";
import { loadCurrentUser } from "../session/user";
import * as settings from "../settings";
import { preserveTestSettings } from "../settings/settings.test-fixture";
import * as groups from "./groups";
import { deleteUser, demoteToGuest } from "./users";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("ipa_group_sync");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");

const config = {
  "freeipa.enable": true,
  "freeipa.url": "ipa.example.test",
  "freeipa.service_user": "fixture",
  "freeipa.service_password": "fictional",
  "freeipa.groups.base_sync": ["cloud"],
  "freeipa.groups.admin": ["reviewers"],
  "freeipa.groups.base_ipa_realm": ["people"],
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("FreeIPA group edits request ordinary synchronization", () => {
  preserveTestSettings(Object.keys(config));
  let userId: string;
  let groupId: string;
  let childId: string;
  let rpc: ReturnType<typeof spyOn<typeof freeipa.client, "call">>;
  let ipaSession: ReturnType<typeof spyOn<typeof freeipa.session, "getServiceSession">>;
  let revoke: ReturnType<typeof spyOn<typeof session, "revokeAllForUser">>;
  beforeEach(async () => {
    setSystemTime(new Date("2026-12-02T12:00:00Z"));
    for (const [key, value] of Object.entries(config)) await settings.set(key, value);
    userId = (await sql`INSERT INTO auth.users(uid,provider,profile) VALUES('ada','ipa','user') RETURNING id`)[0]!.id;
    groupId = (await sql`INSERT INTO auth.groups(cn,name,provider) VALUES('reviewers','reviewers','ipa') RETURNING id`)[0]!.id;
    childId = (await sql`INSERT INTO auth.groups(cn,name,provider) VALUES('team','team','ipa') RETURNING id`)[0]!.id;
    await sql`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name) VALUES(${userId}::uuid,'reviewers')`;
    rpc = spyOn(freeipa.client, "call").mockResolvedValue({ id: 0, error: null, result: { result: {} } });
    ipaSession = spyOn(freeipa.session, "getServiceSession").mockResolvedValue("fixture-session");
    revoke = spyOn(session, "revokeAllForUser").mockResolvedValue(0);
  });
  afterEach(async () => {
    rpc.mockRestore();
    ipaSession.mockRestore();
    revoke.mockRestore();
    setSystemTime();
    await sql`DELETE FROM auth.users`;
    await sql`DELETE FROM auth.groups WHERE provider='ipa'`;
  });

  for (const operation of ["add user", "remove user", "add group", "remove group", "delete"] as const) {
    test(`${operation} requests synchronization after the mirror commits without changing the projection`, async () => {
      if (operation === "remove user")
        await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${userId}::uuid,${groupId}::uuid)`;
      if (operation === "remove group")
        await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${groupId}::uuid,${childId}::uuid)`;
      const requested = Promise.withResolvers<void>();
      const pending = Promise.withResolvers<string>();
      const submit = spyOn(lifecycleJobs, "submitIpaSync").mockImplementation(() => {
        requested.resolve();
        return pending.promise;
      });
      try {
        const result =
          operation === "delete"
            ? await groups.del({ id: groupId, ipaSession: "fixture-session" })
            : await groups[operation.startsWith("add") ? "addMember" : "removeMember"]({
                id: groupId,
                ipaSession: "fixture-session",
                ...(operation.endsWith("user") ? { user: userId } : { group: childId }),
              });
        expect(result.ok).toBe(true);
        await requested.promise;
        const count =
          operation === "delete"
            ? (await sql`SELECT id FROM auth.groups WHERE id=${groupId}::uuid`).length
            : operation.endsWith("user")
              ? (await sql`SELECT user_id FROM auth.user_groups_v2 WHERE user_id=${userId}::uuid AND group_id=${groupId}::uuid`).length
              : (
                  await sql`SELECT parent_group_id FROM auth.group_groups_v2 WHERE parent_group_id=${groupId}::uuid AND child_group_id=${childId}::uuid`
                ).length;
        expect(count).toBe(operation.startsWith("add") ? 1 : 0);
        expect(
          await sql<{ group_name: string }[]>`SELECT group_name FROM auth.ipa_user_effective_groups WHERE user_id=${userId}::uuid`,
        ).toEqual([expect.objectContaining({ group_name: "reviewers" })]);
        expect((await sql<{ profile: string }[]>`SELECT profile FROM auth.users WHERE id=${userId}::uuid`)[0]?.profile).toBe("user");
        expect(rpc.mock.calls.map(([request]) => request.method)).toEqual([
          operation === "delete" ? "group_del" : operation.startsWith("add") ? "group_add_member" : "group_remove_member",
        ]);
      } finally {
        pending.resolve("fixture-sync");
        submit.mockRestore();
      }
    });
  }

  test("a failed submission is logged and leaves the completed group edit successful", async () => {
    const logged = Promise.withResolvers<void>();
    const warn = spyOn(console, "warn").mockImplementation((_source, message) => {
      if (message === "Could not request FreeIPA synchronization; the next scheduled run will retry") logged.resolve();
    });
    const submit = spyOn(lifecycleJobs, "submitIpaSync").mockRejectedValue(new Error("fixture broker unavailable"));
    try {
      expect((await groups.addMember({ id: groupId, user: userId, ipaSession: "fixture-session" })).ok).toBe(true);
      await logged.promise;
      expect(await sql`SELECT user_id FROM auth.user_groups_v2 WHERE user_id=${userId}::uuid AND group_id=${groupId}::uuid`).toHaveLength(
        1,
      );
    } finally {
      submit.mockRestore();
      warn.mockRestore();
    }
  });

  test("a burst of requests joins the same ordinary scheduled job", async () => {
    const ids = await Promise.all([lifecycleJobs.submitIpaSync(), lifecycleJobs.submitIpaSync(), lifecycleJobs.submitIpaSync()]);
    expect(new Set(ids).size).toBe(1);
  });

  test.each(["addMember", "removeMember"] as const)("%s requests no run when FreeIPA rejects the member", async (method) => {
    if (method === "removeMember") await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${userId}::uuid,${groupId}::uuid)`;
    rpc.mockResolvedValue({
      id: 0,
      error: null,
      result: { completed: 0, failed: { member: { user: [["ada", "fixture rejection"]] } }, result: {} },
    });
    const submit = spyOn(lifecycleJobs, "submitIpaSync").mockResolvedValue("fixture-sync");
    try {
      expect(await groups[method]({ id: groupId, user: userId, ipaSession: "fixture-session" })).toMatchObject({
        ok: false,
        error: "fixture rejection",
      });
      expect(submit).not.toHaveBeenCalled();
    } finally {
      submit.mockRestore();
    }
  });

  test.each(["manual demotion", "provider switch", "lifecycle transition", "account deletion"])(
    "%s clears the IPA projection",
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
      expect(await sql`SELECT group_name FROM auth.ipa_user_effective_groups WHERE user_id=${userId}::uuid`).toHaveLength(0);
    },
  );

  for (const method of ["addMember", "removeMember"] as const) {
    test.each(["user", "group"] as const)(
      `${method} requests a run for the successful side when FreeIPA rejects the %s member`,
      async (rejected) => {
        if (method === "removeMember") {
          await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES(${userId}::uuid,${groupId}::uuid)`;
          await sql`INSERT INTO auth.group_groups_v2(parent_group_id,child_group_id) VALUES(${groupId}::uuid,${childId}::uuid)`;
        }
        rpc.mockResolvedValue({
          id: 0,
          error: null,
          result: { completed: 1, failed: { member: { [rejected]: [[rejected, "fixture rejection"]] } }, result: {} },
        });
        const requested = Promise.withResolvers<void>();
        const submit = spyOn(lifecycleJobs, "submitIpaSync").mockImplementation(async () => {
          requested.resolve();
          return "fixture-sync";
        });
        try {
          expect((await groups[method]({ id: groupId, user: userId, group: childId, ipaSession: "fixture-session" })).ok).toBe(false);
          await requested.promise;
          const present = (kind: "user" | "group") => (method === "removeMember" ? rejected === kind : rejected !== kind);
          expect(
            await sql`SELECT user_id FROM auth.user_groups_v2 WHERE user_id=${userId}::uuid AND group_id=${groupId}::uuid`,
          ).toHaveLength(present("user") ? 1 : 0);
          expect(
            await sql`SELECT parent_group_id FROM auth.group_groups_v2 WHERE parent_group_id=${groupId}::uuid AND child_group_id=${childId}::uuid`,
          ).toHaveLength(present("group") ? 1 : 0);
        } finally {
          submit.mockRestore();
        }
      },
    );
  }

  test("the session-user read remains one statement", async () => {
    const meter = await meterSql();
    try {
      expect(
        await meter.during(async () => {
          expect((await loadCurrentUser({ userId, groupsAdmin: ["reviewers"] }))?.roles).toContain("admin");
        }),
      ).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });
});
