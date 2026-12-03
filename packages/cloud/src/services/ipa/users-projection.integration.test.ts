import { afterAll, afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { freeipa } from "../../server/services";
import { transitionIpaUserToLocal } from "../accounts/switching";
import { switchProvider } from "../accounts/users";
import { session } from "../session";
import { loadCurrentUser } from "../session/user";
import * as settings from "../settings";
import { preserveTestSettings } from "../settings/settings.test-fixture";
import * as groups from "./groups";
import { syncUser } from "./sync";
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
  "freeipa.admin_groups": ["reviewers"],
  "freeipa.groups.base_ipa_realm": ["people"],
};

suiteFor(
  "database",
  "valkey",
  "nats",
)("FreeIPA account transitions clear derived memberships", () => {
  preserveTestSettings(Object.keys(config));
  let userId: string;
  let groupId: string;
  let rpc: ReturnType<typeof spyOn<typeof freeipa.client, "call">>;
  let ipaSession: ReturnType<typeof spyOn<typeof freeipa.session, "getServiceSession">>;
  let revoke: ReturnType<typeof spyOn<typeof session, "revokeAllForUser">>;
  beforeEach(async () => {
    setSystemTime(new Date("2026-12-02T12:00:00Z"));
    for (const [key, value] of Object.entries(config)) await settings.set(key, value);
    userId = (await sql`INSERT INTO auth.users(uid,provider,profile) VALUES('ada','ipa','user') RETURNING id`)[0]!.id;
    groupId = (await sql`INSERT INTO auth.groups(cn,name,provider) VALUES('reviewers','reviewers','ipa') RETURNING id`)[0]!.id;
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
      if (path === "lifecycle transition") expect(result).toEqual({ accountExpires: null });
      else expect(result).toMatchObject({ ok: true });
      expect(await sql`SELECT group_name FROM auth.ipa_user_effective_groups WHERE user_id=${userId}::uuid`).toHaveLength(0);
    },
  );

  test("adding a new account to sync scope preserves immediate sign-in", async () => {
    await sql`DELETE FROM auth.ipa_user_effective_groups WHERE user_id=${userId}::uuid`;
    await sql`UPDATE auth.groups SET cn='cloud',name='cloud' WHERE id=${groupId}::uuid`;
    expect((await groups.addMember({ id: groupId, user: userId, ipaSession: "fixture-session" })).ok).toBe(true);
    rpc.mockResolvedValue({ id: 0, error: null, result: { result: { uid: ["ada"] } } });
    expect(await syncUser("ada")).toEqual({ status: "synced", userId });
  });

  test("the session-user read remains one statement", async () => {
    await sql`UPDATE auth.users SET is_admin=true WHERE id=${userId}::uuid`;
    const meter = await meterSql();
    try {
      expect(
        await meter.during(async () => {
          expect((await loadCurrentUser({ userId }))?.roles).toContain("admin");
        }),
      ).toHaveLength(1);
    } finally {
      await meter.close();
    }
  });
});
