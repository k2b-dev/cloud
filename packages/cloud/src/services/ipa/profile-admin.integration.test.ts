import { afterAll, beforeAll, expect, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import * as settings from "../settings";
import { getEffectiveUserGroups, updateUserIpaProfile } from "./profile";

suiteFor("database", "valkey")("administrator projection is separate from directory profile", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("ipa_admin_profile");
  });
  afterAll(async () => {
    await database?.drop();
  });
  test("a synthetic-only projection still rebuilds real directory groups from the mirror", async () => {
    await settings.set("freeipa.groups.base_ipa_realm", ["realm"]);
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users(uid,source,profile,is_admin)
      VALUES ('projection-admin','freeipa','user',true) RETURNING id`;
    const [group] = await sql<{ id: string }[]>`INSERT INTO auth.groups(cn,name,source)
      VALUES ('realm','realm','freeipa') RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2(user_id,group_id) VALUES (${user!.id}::uuid,${group!.id}::uuid)`;
    expect(await getEffectiveUserGroups(user!.id)).toEqual([]);
    await updateUserIpaProfile(user!.id);
    expect(await getEffectiveUserGroups(user!.id)).toEqual(["realm"]);
    expect((await sql`SELECT profile,is_admin FROM auth.users WHERE id=${user!.id}::uuid`)[0]).toEqual({ profile: "user", is_admin: true });
    expect(
      await sql`SELECT 1 FROM auth.ipa_user_effective_groups WHERE user_id=${user!.id}::uuid AND group_name='cloud:admin'`,
    ).toHaveLength(1);
  });
});
