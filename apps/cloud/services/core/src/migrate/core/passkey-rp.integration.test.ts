import { afterAll, beforeAll, expect, test } from "bun:test";
import { encryptValue } from "@k2b/cloud/services/settings/crypto";
import { SQL } from "bun";
import { createDisposableDatabase, databaseSuite } from "../../../../../../../scripts/fixtures/test-infra";
import { migratePasskeyRpIds } from "./passkey-rp";

databaseSuite()("passkey RP migration", () => {
  let database: Awaited<ReturnType<typeof createDisposableDatabase>>, db: SQL;
  beforeAll(async () => {
    database = await createDisposableDatabase("passkey_rp");
    db = new SQL(database.url);
    await db.unsafe(`CREATE SCHEMA auth;CREATE SCHEMA settings;
      CREATE TABLE auth.webauthn_credentials(id integer PRIMARY KEY);
      CREATE TABLE auth.installation(singleton boolean PRIMARY KEY DEFAULT true);
      INSERT INTO auth.installation VALUES (true);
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
    await db`INSERT INTO auth.webauthn_credentials(id) VALUES (4)`;
    await migratePasskeyRpIds(db);
    expect(await db<{ rp_id: string }[]>`SELECT rp_id FROM auth.webauthn_credentials`).toEqual([
      { rp_id: "old-rp.example.test" },
      { rp_id: "old-rp.example.test" },
    ]);
    await db`UPDATE settings.entries SET value=${await encryptValue("https://new-rp.example.test")} WHERE key='app.url'`;
    await db`INSERT INTO auth.webauthn_credentials(id) VALUES (2)`;
    await migratePasskeyRpIds(db);
    expect(await db<{ id: number; rp_id: string }[]>`SELECT id,rp_id FROM auth.webauthn_credentials ORDER BY id`).toEqual([
      { id: 1, rp_id: "old-rp.example.test" },
      { id: 2, rp_id: "" },
      { id: 4, rp_id: "old-rp.example.test" },
    ]);
    // A repeat start after changing the host must not repeat exclusive DDL.
    const ready = Promise.withResolvers<void>(),
      release = Promise.withResolvers<void>();
    const reader = db.begin(async (tx) => {
      await tx`LOCK TABLE auth.webauthn_credentials IN ACCESS SHARE MODE`;
      ready.resolve();
      await release.promise;
    });
    await ready.promise;
    const restart = migratePasskeyRpIds(db);
    try {
      expect(await Promise.race([restart.then(() => true), Bun.sleep(1000).then(() => false)])).toBe(true);
    } finally {
      release.resolve();
      await reader;
      await restart;
    }
  });
  test("an invalid RP leaves unknown credentials unavailable to the administrator guard", async () => {
    await db`UPDATE settings.entries SET value=${await encryptValue("http://untrusted.example.test")} WHERE key='app.url'`;
    await db`INSERT INTO auth.webauthn_credentials(id,rp_id) VALUES (3,NULL)`;
    await migratePasskeyRpIds(db);
    expect((await db`SELECT rp_id FROM auth.webauthn_credentials WHERE id=3`)[0]?.rp_id).toBeNull();
  });
  test("an empty registry still remembers the legacy host before an old writer inserts a key", async () => {
    await db`TRUNCATE auth.webauthn_credentials`;
    await db`UPDATE auth.installation SET legacy_passkey_rp_id=NULL`;
    await db`UPDATE settings.entries SET value=${await encryptValue("https://old-rp.example.test")} WHERE key='app.url'`;
    await migratePasskeyRpIds(db);
    await db`UPDATE settings.entries SET value=${await encryptValue("https://new-rp.example.test")} WHERE key='app.url'`;
    await db`INSERT INTO auth.webauthn_credentials(id,rp_id) VALUES (5,NULL)`;
    await migratePasskeyRpIds(db);
    expect((await db`SELECT rp_id FROM auth.webauthn_credentials WHERE id=5`)[0]?.rp_id).toBe("");
  });
});
