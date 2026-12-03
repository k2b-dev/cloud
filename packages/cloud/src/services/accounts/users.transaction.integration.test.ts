import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL } from "bun";
import { databaseSuite, requireDatabaseUrl } from "../../../../../scripts/fixtures/test-infra";
import { get } from "./users";

const suite = databaseSuite();
let db: SQL;
suite("user reads on a reserved authorization connection", () => {
  beforeAll(() => {
    db = new SQL(requireDatabaseUrl(), { max: 1 });
  });
  afterAll(async () => {
    await db?.close();
  });
  test("a one-connection transaction reads its own uncommitted account and administrator field", async () => {
    const rollback = new Error("fixture rollback");
    const id = "cf220000-0000-4000-8000-000000000001";
    await expect(
      db.begin(async (tx) => {
        await tx`INSERT INTO auth.users(id,uid,provider,profile,admin) VALUES(${id}::uuid,'app-pwa-user-tx','local','user',true)`;
        const user = await get({ id }, { db: tx });
        expect(user?.id).toBe(id);
        expect(user?.roles).toContain("admin");
        expect(user?.profile).toBe("user");
        await tx`UPDATE auth.users SET provider='ipa',admin=false WHERE id=${id}::uuid`;
        await tx`UPDATE auth.users SET is_admin=true WHERE id=${id}::uuid`;
        expect((await get({ id }, { db: tx }))?.roles).toContain("admin");
        await tx`UPDATE auth.users SET is_admin=false WHERE id=${id}::uuid`;
        expect((await get({ id }, { db: tx }))?.roles).not.toContain("admin");
        throw rollback;
      }),
    ).rejects.toBe(rollback);
    expect(await get({ id }, { db })).toBeNull();
  });
});
