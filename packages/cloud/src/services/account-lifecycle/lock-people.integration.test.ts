import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import { transactionOverPeople } from "./lock-people";

suiteFor("database", "valkey")("a transaction over many people", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  beforeAll(async () => {
    database = await useMigratedDatabase("lock_people");
  });
  afterEach(() => sql`DELETE FROM auth.users`);
  afterAll(async () => {
    await database?.drop();
  });

  test("gives up with an error when somebody is busy every time, and changes nothing", async () => {
    const people = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile)
      VALUES ('anna', 'ipa', 'user'), ('ben', 'ipa', 'user') RETURNING id`;
    const ids = people.map(({ id }) => id);
    const holder = await sql.reserve();
    let begun = 0;
    try {
      await holder`BEGIN`;
      const changed = transactionOverPeople(async (tx, lockPeople) => {
        // The one who was busy is next. So that one is free now, and the other one is busy.
        await holder`ROLLBACK`;
        await holder`BEGIN`;
        await holder`SELECT 1 FROM auth.users WHERE id = ${ids[++begun % 2]!}::uuid FOR SHARE`;
        await lockPeople({ leaving: [], renamed: ids });
        await tx`UPDATE auth.users SET uid = uid || '-new'`;
      });
      await expect(changed).rejects.toThrow("Nothing was changed, and it can run again.");
    } finally {
      await holder`ROLLBACK`;
      holder.release();
    }
    expect(begun).toBe(50);
    const names = await sql<{ uid: string }[]>`SELECT uid FROM auth.users ORDER BY uid`;
    expect(names.map(({ uid }) => uid)).toEqual(["anna", "ben"]);
  }, 30_000);
});
