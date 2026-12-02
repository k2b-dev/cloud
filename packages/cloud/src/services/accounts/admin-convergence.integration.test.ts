import { afterAll, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { IDENTITY_REFRESH_TIMEOUT_MS } from "../identity/constants";
import { getIdentityRuntimeConfig, invalidateIdentityRuntimeConfig } from "../identity/runtime-config.last-release.test-fixture";
import * as settings from "../settings";
import { applySourceAdmins } from "./source-admins";

suiteFor("database", "valkey")("rolling administrator convergence", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("admin_convergence");
  });
  afterAll(async () => {
    setSystemTime();
    await database?.drop();
  });

  test("an old sync and a delayed old cache loader converge within 690 seconds; newer directory removal is never reversed", async () => {
    const epoch = Date.parse("2030-01-02T03:04:05Z");
    const at = (ms: number) => setSystemTime(new Date(epoch + ms));
    at(0);
    await sql`INSERT INTO auth.users(uid,source,profile,is_admin,mail) VALUES ('core','core','user',true,'core@example.test')`;
    const [target] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin,admin_claim)
      VALUES ('directory','freeipa','user',true,true) RETURNING id`;
    const id = target!.id;
    await sql`UPDATE auth.sources SET may_set_admin=true WHERE id='freeipa'`;
    // Real last-release group-based reader and full-sync projection statements, against the new schema.
    const oldAdmin = async () => {
      const groups = (await getIdentityRuntimeConfig()).groupsAdmin;
      return (
        (
          await sql`SELECT 1 FROM auth.users u WHERE u.id=${id}::uuid AND u.profile='user'
        AND ((u.provider='local' AND u.admin) OR (u.provider='ipa' AND EXISTS (
          SELECT 1 FROM auth.ipa_user_effective_groups eg WHERE eg.user_id=u.id AND eg.group_name=ANY(${groups}::text[]))))`
        ).length > 0
      );
    };
    const newAdmin = async () => (await sql`SELECT is_admin FROM auth.users WHERE id=${id}::uuid`)[0]?.is_admin;
    const oldSync = (groups: string[]) =>
      sql.begin(async (tx) => {
        await tx`UPDATE auth.users SET admin=false WHERE id=${id}::uuid`;
        await tx`DELETE FROM auth.ipa_user_effective_groups WHERE user_id IN (SELECT id FROM auth.users WHERE provider='ipa')`;
        for (const group of groups)
          await tx`INSERT INTO auth.ipa_user_effective_groups(user_id,group_name)
        VALUES (${id}::uuid,${group}) ON CONFLICT DO NOTHING`;
      });
    const stale = Promise.withResolvers<unknown>();
    const read = spyOn(settings, "get").mockRejectedValue(new Error("Unexpected settings load"));
    const sharedCache = (groups: string[] | Promise<unknown>) => {
      read.mockResolvedValueOnce("https://cloud.example.test").mockReturnValueOnce(Promise.resolve(groups));
    };
    invalidateIdentityRuntimeConfig();
    try {
      await oldSync(["directory-admins"]);
      sharedCache(["directory-admins"]);
      expect(await oldAdmin()).toBe(true);
      // Removal in FreeIPA: an older sync already sees it; no claim writer has run yet.
      await oldSync([]);
      expect(await oldAdmin()).toBe(false);
      expect(await newAdmin()).toBe(true);
      at(239_999);
      sharedCache(["directory-admins"]);
      await oldAdmin();
      at(299_999);
      sharedCache(stale.promise);
      const loading = oldAdmin();
      // Capture the shared-cache result just before its 300 s expiry; resolve within the 30 s loader bound.
      at(299_999 + IDENTITY_REFRESH_TIMEOUT_MS - 1);
      stale.resolve(["directory-admins"]);
      expect(await loading).toBe(false);
      at(389_997);
      expect(await oldAdmin()).toBe(false);
      at(390_000);
      sharedCache(["cloud:admin"]);
      expect(await oldAdmin()).toBe(true); // Compatibility field; no claim reversal.
      at(689_999);
      expect(await newAdmin()).toBe(true);
      at(690_000);
      const newer = new Date(epoch + 690_000).toISOString();
      await sql.begin((tx) => applySourceAdmins(tx, "freeipa", [{ id, admin: false, observedAt: newer }]));
      sharedCache(["cloud:admin"]);
      expect(await oldAdmin()).toBe(false);
      expect(await newAdmin()).toBe(false);
      // An old snapshot's projection and delayed source report cannot recreate the effective grant.
      await oldSync(["directory-admins"]);
      await sql.begin((tx) => applySourceAdmins(tx, "freeipa", [{ id, admin: true, observedAt: new Date(epoch).toISOString() }]));
      at(990_000);
      sharedCache(["cloud:admin"]);
      expect(await oldAdmin()).toBe(false);
      expect(await newAdmin()).toBe(false);
      expect(read.mock.calls.map((args) => args[0])).toEqual(Array.from({ length: 6 }, () => ["app.url", "freeipa.groups.admin"]).flat());
    } finally {
      stale.resolve([]);
      read.mockRestore();
      invalidateIdentityRuntimeConfig();
      setSystemTime();
    }
  });
});
