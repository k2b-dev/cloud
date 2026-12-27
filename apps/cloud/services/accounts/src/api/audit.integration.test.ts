import { afterAll, expect, test } from "bun:test";
import { sql } from "@k2b/cloud";
import { audit } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { meterSql } from "../../../../../../scripts/fixtures/sql-meter";
import { suiteFor } from "../../../../../../scripts/fixtures/test-infra";
import "../../../../../../scripts/fixtures/authorization-preload";
import auditRoutes from "./audit";

const suite = suiteFor("database", "nats", "valkey");
const created: string[] = [];

const person = async (name: string, admin = false) => {
  const [user] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, admin)
    VALUES (${`accounts-audit-${crypto.randomUUID()}`}, 'local', 'user', ${name}, ${admin}) RETURNING id`;
  created.push(user!.id);
  return user!.id;
};

type Listed = { events: Array<{ action: string; actor: { userId: string | null; uid: string | null; displayName?: string } }> };

suite("Accounts audit", () => {
  afterAll(async () => {
    for (const id of created) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  test("names actors recorded with only a user ID, and leaves deleted actors unnamed", async () => {
    const adminId = await person("Admin Example", true);
    const actorId = await person("Mara Lind");
    const goneId = crypto.randomUUID();
    const action = `test.audit.actor.${crypto.randomUUID().slice(0, 8)}`;
    await audit.record({ action, outcome: "allowed", actor: { userId: actorId } });
    await audit.record({ action, outcome: "allowed", actor: { userId: goneId } });
    await audit.record({ action, outcome: "allowed", actor: { userId: adminId, uid: "recorded-login" } });

    const response = await auditRoutes.request(`/?action=${action}`, {
      headers: { cookie: `session_token=${await createTestSession(adminId)}`, "x-forwarded-for": uniqueCallerAddress() },
    });
    expect(response.status).toBe(200);
    const { events } = (await response.json()) as Listed;
    const byUser = new Map(events.map((event) => [event.actor.userId, event.actor]));
    expect(byUser.get(actorId)).toEqual(expect.objectContaining({ uid: null, displayName: "Mara Lind" }));
    expect(byUser.get(goneId)).not.toHaveProperty("displayName");
    // A recorded login stays authoritative; no lookup replaces it.
    expect(byUser.get(adminId)).toEqual(expect.objectContaining({ uid: "recorded-login" }));
    expect(byUser.get(adminId)).not.toHaveProperty("displayName");
  });
  test("an entry that a service account made says so in one sentence, and an entry from before has the fields it always had", async () => {
    const adminId = await person("Admin Example", true);
    const [{ uid } = { uid: "" }] = await sql<{ uid: string }[]>`SELECT uid FROM auth.users WHERE id = ${adminId}::uuid`;
    const action = `test.audit.account.${crypto.randomUUID().slice(0, 8)}`;
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
      VALUES ('Backup script', 'user_delegated', ${adminId}::uuid) RETURNING id`;
    await sql`INSERT INTO audit.events (action, outcome, actor_user_id, actor_uid, actor_account_kind, actor_account_id) VALUES
      (${action}, 'allowed', ${adminId}::uuid, 'anna', 'service_account', ${account!.id}::uuid),
      (${action}, 'allowed', ${adminId}::uuid, 'anna', 'person', ${adminId}::uuid),
      (${action}, 'allowed', ${adminId}::uuid, 'anna', NULL, NULL)`;
    const read = async (locale: string) => {
      const response = await auditRoutes.request(`/?action=${action}`, {
        headers: {
          cookie: `session_token=${await createTestSession(adminId)}`,
          "x-forwarded-for": uniqueCallerAddress(),
          "accept-language": locale,
        },
      });
      expect(response.status).toBe(200);
      return ((await response.json()) as { events: { actor: Record<string, unknown> }[] }).events.map(({ actor }) => actor);
    };
    const before = { userId: adminId, uid: "anna", provider: null, roles: [] };
    const [old, own, made] = await read("en");
    expect(old).toEqual(before);
    expect(own).toEqual({ ...before, account: { kind: "person", id: adminId } });
    const byKey = { ...before, account: { kind: "service_account", id: account!.id }, label: `${uid} via Backup script` };
    expect(made).toEqual(byKey);
    expect((await read("de"))[2]).toEqual({ ...byKey, label: `${uid} über Backup script` });
    // The key is gone, its entry still says which one it was.
    await sql`DELETE FROM auth.service_accounts WHERE id = ${account!.id}::uuid`;
    expect((await read("en"))[2]).toEqual(byKey);
  });
  test("only administrators page through filtered lifecycle records, without deleted metadata or reminder addresses", async () => {
    const marker = `life-${crypto.randomUUID()}`;
    const headers = async (id: string) => ({
      cookie: `session_token=${await createTestSession(id)}`,
      "x-forwarded-for": uniqueCallerAddress(),
    });
    const admin = await headers(await person("Admin Example", true));
    const user = await headers(await person("User Example"));
    try {
      for (const index of [1, 2, 3]) {
        const uid = `${marker}-${index}`;
        await sql`INSERT INTO auth.deleted_accounts (deleted_user_id, uid, reason, deleted_at, meta)
          VALUES (${crypto.randomUUID()}::uuid, ${uid}, ${index === 3 ? "manual_demote" : "manual_delete"},
            '2026-11-18'::timestamptz + ${index} * interval '1 day', '{"detail":"detail only"}'::jsonb)`;
        await sql`INSERT INTO auth.account_lifecycle_reminders (kind, threshold_days, target_expiry_at, uid, mail, status, created_at)
          VALUES ('account_expiry', 7, '2026-12-01'::timestamptz, ${uid}, 'recipient@example.test', ${index === 3 ? "error" : "pending"},
            '2026-11-18'::timestamptz + ${index} * interval '1 day')`;
      }

      for (const [path, filter] of [
        ["deleted-accounts", "reason=manual_delete"],
        ["reminders", "status=pending"],
      ] as const) {
        const url = `/${path}?search=${marker}&${filter}&page=2&per_page=1`;
        expect((await auditRoutes.request(url, { headers: user })).status).toBe(403);
        expect((await auditRoutes.request(`/${path}?per_page=101`, { headers: admin })).status).toBe(400);
        expect((await auditRoutes.request(`/${path}?${filter}x`, { headers: admin })).status).toBe(400);
        const first = await auditRoutes.request(url, { headers: admin });
        expect(first.status).toBe(200);
        const meter = await meterSql();
        try {
          const statements = await meter.during(async () => {
            const response = await auditRoutes.request(url, { headers: admin });
            expect(response.status).toBe(200);
            const data = await response.json();
            expect(data.pagination).toEqual({ page: 2, per_page: 1, total: 2, total_pages: 2, has_next: false });
            expect(data.items).toHaveLength(1);
            expect(data.items[0].uid).toBe(`${marker}-1`);
            expect(data.items[0]).not.toHaveProperty("meta");
            if (path === "reminders") expect(data.items[0]).not.toHaveProperty("mail");
          });
          // One session lookup, one count and one page, regardless of the number of records.
          expect(statements).toHaveLength(3);
        } finally {
          await meter.close();
        }
      }
    } finally {
      await sql`DELETE FROM auth.deleted_accounts WHERE uid LIKE ${marker + "-%"}`;
      await sql`DELETE FROM auth.account_lifecycle_reminders WHERE uid LIKE ${marker + "-%"}`;
    }
  });
});
