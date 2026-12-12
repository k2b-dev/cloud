import { afterAll, beforeAll, expect, test } from "bun:test";
import { meterSql } from "../../../../../scripts/fixtures/sql-meter";
import { initializeTestPlatform, suiteFor, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { sql } from "../../runtime/clients";
import * as settings from "../settings";
import { requireConfirmedBrowserSignIn } from "./recent";
import { SHARED_WORKSTATION_IDLE_SETTING } from "./shared-workstation";

suiteFor("database", "valkey")("recent browser sign-in policy connection", () => {
  let database: Awaited<ReturnType<typeof useMigratedDatabase>>;
  let actor: { userId: string; sid: string };
  const previousMax = process.env.CLOUD_DATABASE_POOL_MAX;

  beforeAll(async () => {
    database = await useMigratedDatabase("recent_session_policy");
    const [user] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile)
      VALUES ('recent-session-policy', 'local', 'user') RETURNING id`;
    const sid = "00000000-0000-4000-8000-000000000001";
    await sql`INSERT INTO auth.signing_keys
      (purpose, state, kid, public_jwk, encrypted_private_jwk, encryption_key_id,
       activate_at, activated_at, sign_until, retired_at, verify_until)
      VALUES ('session', 'retired', ${sid}, '{}'::jsonb, 'test', 'test',
        now() - interval '2 days', now() - interval '2 days', now() - interval '1 day',
        now() - interval '1 day', now() - interval '1 hour')`;
    await sql`INSERT INTO auth.session_families (sid, user_id, auth_epoch, signing_kid, issued_at, expires_at)
      SELECT ${sid}::uuid, id, auth_epoch, ${sid}, now(), now() + interval '1 hour'
      FROM auth.users WHERE id = ${user!.id}::uuid`;
    actor = { userId: user!.id, sid };
    await settings.set(SHARED_WORKSTATION_IDLE_SETTING, 10);
    process.env.CLOUD_DATABASE_POOL_MAX = "1";
    await initializeTestPlatform();
  }, 120_000);

  afterAll(async () => {
    if (previousMax === undefined) delete process.env.CLOUD_DATABASE_POOL_MAX;
    else process.env.CLOUD_DATABASE_POOL_MAX = previousMax;
    await sql.close();
    await database?.drop();
  });

  test("a cold policy read uses the held connection and a warm read keeps its statement budget", async () => {
    const meter = await meterSql();
    const pool = sql;
    // Bound a regression even for ordinary Bun transactions: closing the sole
    // connection releases both the transaction and its queued global-pool read.
    const watchdog = setTimeout(() => void pool.close({ timeout: 0 }), 2_000);
    try {
      expect(pool.options.max).toBe(1);
      for (const cold of [true, false]) {
        if (cold) await settings.invalidateSettingsCache([SHARED_WORKSTATION_IDLE_SETTING]);
        else await settings.get(SHARED_WORKSTATION_IDLE_SETTING);
        await pool.begin(async (tx) => {
          const statements = await meter.during(async () => {
            expect(
              await requireConfirmedBrowserSignIn(tx, actor, (code) => {
                throw new Error(code);
              }),
            ).toMatchObject({ id: actor.userId });
          });
          // Session, account and category reads; only a cold policy adds SQL.
          expect(statements).toHaveLength(cold ? 4 : 3);
          expect(statements.filter((statement) => statement.startsWith("SELECT key, value FROM settings.entries"))).toHaveLength(
            cold ? 1 : 0,
          );
        });
      }
    } finally {
      clearTimeout(watchdog);
      await meter.close();
    }
  });
});
