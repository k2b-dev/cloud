import { afterAll, beforeAll, expect, test } from "bun:test";
import { SQL } from "bun";
import { createDisposableDatabase, databaseSuite } from "../../../../../scripts/fixtures/test-infra";
import { encryptValue } from "@k2b/cloud/services/settings/crypto";
import { migratePasskeyRpIds } from "./passkey-rp";

databaseSuite()("passkey RP migration", () => {
  let database: Awaited<ReturnType<typeof createDisposableDatabase>>, db: SQL;
  beforeAll(async () => {
    database = await createDisposableDatabase("passkey_rp");
    db = new SQL(database.url);
    await db.unsafe(`CREATE SCHEMA auth;CREATE SCHEMA settings;
      CREATE TABLE auth.webauthn_credentials(id integer PRIMARY KEY);
      CREATE TABLE settings.entries(key text PRIMARY KEY,value text NOT NULL)`);
  });
  afterAll(async () => {
    await db?.close();
    await database?.drop();
  });
  test("annotates existing keys once and catches NULL rows from old writers on the next start", async () => {
    await db`INSERT INTO settings.entries VALUES ('app.url',${await encryptValue("https://old-rp.example.test")})`;
    await db`INSERT INTO auth.webauthn_credentials(id) VALUES (1)`;
    await migratePasskeyRpIds(db);
    await migratePasskeyRpIds(db);
    expect(await db<{ rp_id: string }[]>`SELECT rp_id FROM auth.webauthn_credentials`).toEqual([{ rp_id: "old-rp.example.test" }]);
    await db`UPDATE settings.entries SET value=${await encryptValue("https://new-rp.example.test")} WHERE key='app.url'`;
    await db`INSERT INTO auth.webauthn_credentials(id) VALUES (2)`;
    await migratePasskeyRpIds(db);
    expect(await db<{ id: number; rp_id: string }[]>`SELECT id,rp_id FROM auth.webauthn_credentials ORDER BY id`).toEqual([
      { id: 1, rp_id: "old-rp.example.test" },
      { id: 2, rp_id: "new-rp.example.test" },
    ]);
  });
  test("an invalid RP leaves unknown credentials unavailable to the administrator guard", async () => {
    await db`UPDATE settings.entries SET value=${await encryptValue("http://untrusted.example.test")} WHERE key='app.url'`;
    await db`INSERT INTO auth.webauthn_credentials(id) VALUES (3)`;
    await migratePasskeyRpIds(db);
    expect((await db`SELECT rp_id FROM auth.webauthn_credentials WHERE id=3`)[0]?.rp_id).toBeNull();
  });
});
