import { afterAll, expect, test } from "bun:test";
import type { SQL } from "bun";
import { Hono } from "hono";
import { suiteFor } from "../../../../scripts/fixtures/test-infra";
import "../../../../scripts/fixtures/authorization-preload";
import { getProcessNats } from "../_internal/process-sync";
import { pgOutboxKey, workWakeSubject } from "../_internal/work-wake";
import { sql } from "../runtime/clients";
import { connections } from "../runtime/connections";
import { withAccountAdminTransaction, withAdminTransaction } from "../services/accounts/admin-guard";
import * as groups from "../services/accounts/groups";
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

  test("signing out everywhere and signing out one session wake", async () => {
    const id = await user();
    const app = new Hono().post("/login", async (c) => c.text(await session.create(c, id, { method: "password", notify: null })));
    const response = await app.request("/login", { method: "POST" });
    expect(response.status).toBe(200);
    const token = await response.text();
    expect(await wakesOf(() => session.revoke(token))).toBe(1);
    expect(await wakesOf(() => session.revokeAllForUser(id))).toBe(1);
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
});
