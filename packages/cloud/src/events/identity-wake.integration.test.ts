import { afterAll, expect, test } from "bun:test";
import type { SQL } from "bun";
import { Hono } from "hono";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { bindProcessApplicationId, clearProcessApplicationId, getProcessApplicationId } from "../_internal/process-identity";
import { getProcessNats } from "../_internal/process-sync";
import { pgOutboxKey, workWakeSubject } from "../_internal/work-wake";
import { sql } from "../runtime/clients";
import { connections } from "../runtime/connections";
import { accountSource } from "../services/account-source";
import { withAccountAdminTransaction, withAdminTransaction } from "../services/accounts/admin-guard";
import * as groups from "../services/accounts/groups";
import { pwaDevices } from "../services/pwa-devices";
import { session } from "../services/session";

/**
 * Identity rows reach open connections through Core's live outbox. The owners
 * of identity changes wake its dispatcher after the commit, so the change does
 * not wait for the next safety scan; a rolled-back change wakes nothing.
 */
suiteFor(
  "database",
  "nats",
  "valkey",
)("identity changes wake Core's live delivery", () => {
  const users = new Set<string>();
  const groupIds = new Set<string>();

  afterAll(async () => {
    for (const id of groupIds) await sql`DELETE FROM auth.groups WHERE id = ${id}::uuid`;
    for (const id of users) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  const user = async () => {
    const id = crypto.randomUUID();
    users.add(id);
    await sql`INSERT INTO auth.users(id, uid, provider, profile) VALUES (${id}::uuid, ${id}, 'local', 'user')`;
    return id;
  };

  /** Counts the wakes of Core's live dispatcher that the change sends after `run` settles. */
  const wakesOf = async (run: () => Promise<unknown>): Promise<number> => {
    const nats = getProcessNats();
    let count = 0;
    const subject = workWakeSubject(connections().nats.namespace, pgOutboxKey("events.outbox", { kind: "live", app_id: "core" }));
    const subscription = nats.subscribe(subject, {
      callback: () => {
        count++;
      },
    });
    try {
      await nats.flush();
      await run().catch(() => {});
      // The server answers the flush after it delivered every earlier publish of this connection.
      await nats.flush();
      return count;
    } finally {
      subscription.unsubscribe();
    }
  };

  test("an account change wakes once it commits, a rolled-back one does not", async () => {
    const id = await user();
    const rename = (tx: SQL) => tx`UPDATE auth.users SET display_name = 'Wake Example' WHERE id = ${id}::uuid`;
    expect(await wakesOf(() => withAdminTransaction({ action: "test.identity_wake" }, rename))).toBe(1);
    expect(await wakesOf(() => withAccountAdminTransaction(id, { action: "test.identity_wake" }, rename))).toBe(1);
    const failing = async (tx: SQL) => {
      await rename(tx);
      throw new Error("rolled back");
    };
    expect(await wakesOf(() => withAdminTransaction({ action: "test.identity_wake" }, failing))).toBe(0);
    expect(await wakesOf(() => withAccountAdminTransaction(id, { action: "test.identity_wake" }, failing))).toBe(0);
  });

  test("an account change that retries in the administrator lock order wakes once", async () => {
    const id = await user();
    await sql`UPDATE auth.users SET is_admin = true WHERE id = ${id}::uuid`;
    const rename = (tx: SQL) => tx`UPDATE auth.users SET display_name = 'Wake Admin' WHERE id = ${id}::uuid`;
    expect(await wakesOf(() => withAccountAdminTransaction(id, { action: "test.identity_wake" }, rename))).toBe(1);
  });

  test("signing out everywhere and signing out one session wake", async () => {
    const id = await user();
    const app = new Hono().post("/login", async (c) => c.text(await session.create(c, id, { method: "password", notify: null })));
    const response = await app.request("/login", { method: "POST" });
    expect(response.status).toBe(200);
    const token = await response.text();
    expect(await wakesOf(() => session.revoke(token))).toBe(1);
    expect(await wakesOf(() => session.revokeAllForUser(id))).toBe(1);
  });

  test("signing out the other sign-ins wakes, an unknown account does not", async () => {
    const id = await user();
    expect(await wakesOf(() => session.endOtherSignIns(id, { reason: "sign_out_others" }))).toBe(1);
    expect(await wakesOf(() => session.endOtherSignIns(crypto.randomUUID(), { reason: "sign_out_others" }))).toBe(0);
  });

  test("a group membership change wakes, a refused one does not", async () => {
    const id = await user();
    const [group] = await sql<{ id: string }[]>`
      INSERT INTO auth.groups (cn, provider, name) VALUES (${`wake-${id}`}, 'local', 'Wake Example') RETURNING id`;
    groupIds.add(group!.id);
    expect(await wakesOf(() => groups.addMember({ id: group!.id, user: id }))).toBe(1);
    expect(await wakesOf(() => groups.addMember({ id: group!.id, user: id }))).toBe(0);
    expect(await wakesOf(() => groups.removeMember({ id: group!.id, user: id }))).toBe(1);
  });

  test("removing a phone wakes, a phone that is not there does not", async () => {
    const id = await user();
    const [own, other] = [crypto.randomUUID(), crypto.randomUUID()];
    await sql`INSERT INTO auth.pwa_devices (id, user_id, name, platform, auth_epoch, secret_hash, rotated_at)
      SELECT d.id, u.id, 'Wake phone', 'other', u.auth_epoch, ${"0".repeat(64)}, now()
      FROM auth.users u CROSS JOIN (VALUES (${own}::uuid), (${other}::uuid)) AS d(id) WHERE u.id = ${id}::uuid`;
    expect(await wakesOf(() => pwaDevices.revoke({ userId: id }, own))).toBe(1);
    expect(await wakesOf(() => pwaDevices.revokeUserDevice({ userId: id, admin: true }, id, other))).toBe(1);
    expect(await wakesOf(() => pwaDevices.revokeUserDevice({ userId: id, admin: true }, id, crypto.randomUUID()))).toBe(0);
  });

  test("a directory source that ends sessions or removes an account wakes, an unknown account does not", async () => {
    const [ended, removed] = [crypto.randomUUID(), crypto.randomUUID()];
    for (const id of [ended, removed]) {
      users.add(id);
      await sql`INSERT INTO auth.users (id, uid, provider, source, external_id, profile)
        VALUES (${id}::uuid, ${`wake-${id}`}, 'ipa', 'freeipa', ${`e-${id}`}, 'user')`;
    }
    const [source] = await sql<{ app_owned: boolean }[]>`SELECT app_owned FROM auth.sources WHERE id = 'freeipa'`;
    const host = getProcessApplicationId();
    await sql`UPDATE auth.sources SET app_owned = true WHERE id = 'freeipa'`;
    clearProcessApplicationId();
    bindProcessApplicationId("freeipa", ["accounts:source"]);
    try {
      expect(await wakesOf(() => accountSource.endSessions({ externalId: `e-${ended}` }))).toBe(1);
      expect(await wakesOf(() => accountSource.remove({ externalId: `e-${removed}`, purge: false }))).toBe(1);
      expect(await wakesOf(() => accountSource.endSessions({ externalId: "e-unknown" }))).toBe(0);
    } finally {
      clearProcessApplicationId();
      if (host) bindProcessApplicationId(host);
      await sql`UPDATE auth.sources SET app_owned = ${source!.app_owned} WHERE id = 'freeipa'`;
    }
  });
});
