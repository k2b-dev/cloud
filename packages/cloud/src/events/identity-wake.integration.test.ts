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
import { mutateMachineGroupMember } from "../services/accounts/machine-group-management";
import * as accountUsers from "../services/accounts/users";
import { prepareIdentitySigner, revokeIdentitySigningKey } from "../services/identity/key-ring";
import { pwaDevices } from "../services/pwa-devices";
import { serviceAccountCredentials } from "../services/service-account-credentials";
import { serviceAccounts } from "../services/service-accounts";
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
  const accountIds = new Set<string>();

  afterAll(async () => {
    for (const id of accountIds) await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
    for (const id of groupIds) await sql`DELETE FROM auth.groups WHERE id = ${id}::uuid`;
    for (const id of users) await sql`DELETE FROM auth.users WHERE id = ${id}::uuid`;
  });

  const machine = async () => {
    const created = await serviceAccounts.createStandalone({ name: `Wake ${crypto.randomUUID()}`, kind: "standalone" });
    if (!created.ok) throw new Error(created.error.message);
    accountIds.add(created.data.id);
    return created.data;
  };

  const apiKey = async (serviceAccountId: string, scopes = ["read"]) => {
    const created = await serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Wake key", scopes });
    if (!created.ok) throw new Error(created.error.message);
    return created.data.credential.id;
  };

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

  test("disabling or deleting a service account wakes, an unknown one does not", async () => {
    const account = await machine();
    expect(await wakesOf(() => serviceAccounts.setStatus({ id: account.id, status: "disabled" }))).toBe(1);
    expect(await wakesOf(() => serviceAccounts.setStatus({ id: crypto.randomUUID(), status: "disabled" }))).toBe(0);
    expect(await wakesOf(() => serviceAccounts.delete({ id: account.id }))).toBe(1);
    expect(await wakesOf(() => serviceAccounts.delete({ id: account.id }))).toBe(0);

    const resource = { appId: "core", resourceType: "wake-example", resourceId: crypto.randomUUID() };
    const bound = await serviceAccounts.createResourceBound({ name: "Wake resource", ...resource });
    if (!bound.ok) throw new Error(bound.error.message);
    accountIds.add(bound.data.id);
    expect(await wakesOf(() => serviceAccounts.deleteForResource(resource))).toBe(1);
    expect(await wakesOf(() => serviceAccounts.deleteForResource(resource))).toBe(0);
  });

  test("revoking an API key wakes once it commits, a caller's open transaction leaves the wake to its owner", async () => {
    const account = await machine();
    const system = { service: "identity-wake-test", reason: "example" };
    const [first, second] = [await apiKey(account.id), await apiKey(account.id)];
    expect(await wakesOf(() => serviceAccountCredentials.revoke({ credentialId: first, system }))).toBe(1);
    expect(await wakesOf(() => serviceAccountCredentials.revoke({ credentialId: crypto.randomUUID(), system }))).toBe(0);
    expect(await wakesOf(() => sql.begin((db) => serviceAccountCredentials.revoke({ credentialId: second, system }, { db })))).toBe(0);

    const id = await user();
    const holder = await serviceAccountCredentials.getOrCreateUserDelegatedServiceAccount({ userId: id });
    if (!holder.ok) throw new Error(holder.error.message);
    const own = await apiKey(holder.data.id);
    const owner = await accountUsers.get({ id });
    if (!owner) throw new Error("Missing fixture account");
    expect(await wakesOf(() => serviceAccountCredentials.revokeForDelegatedUser({ credentialId: own, user: owner }))).toBe(1);
    expect(await wakesOf(() => serviceAccountCredentials.revokeForDelegatedUser({ credentialId: own, user: owner }))).toBe(0);
  });

  test("a group change by a managing service account wakes, a refused one does not", async () => {
    const [id, account] = [await user(), await machine()];
    const [group] = await sql<{ id: string }[]>`
      INSERT INTO auth.groups (cn, provider, name) VALUES (${`wake-machine-${id}`}, 'local', 'Wake machine') RETURNING id`;
    groupIds.add(group!.id);
    const actor = (credentialId: string) => ({
      kind: "service_account" as const,
      serviceAccount: account,
      delegatedUser: null,
      scopes: ["write"],
      credentialId,
    });
    const credentialId = await apiKey(account.id, ["write"]);
    const change = (operation: "add" | "remove") =>
      mutateMachineGroupMember({ actor: actor(credentialId), id: group!.id, userId: id, operation });
    expect(await wakesOf(() => change("add"))).toBe(0);
    await sql`INSERT INTO auth.group_manager_service_accounts(group_id, service_account_id) VALUES (${group!.id}::uuid, ${account.id}::uuid)`;
    expect(await wakesOf(() => change("add"))).toBe(1);
    expect(await wakesOf(() => change("remove"))).toBe(1);
  });

  test("revoking a signing key wakes, an unknown key does not", async () => {
    await prepareIdentitySigner("oauth");
    const kid = crypto.randomUUID();
    await sql`INSERT INTO auth.signing_keys (purpose, state, kid, alg, public_jwk, encrypted_private_jwk, encryption_key_id,
        created_at, activate_at, sign_until, verify_until, retired_at)
      SELECT purpose, 'retired', ${kid}, alg, public_jwk, encrypted_private_jwk, encryption_key_id,
        created_at, activate_at, sign_until, verify_until, now()
      FROM auth.signing_keys WHERE purpose = 'oauth' AND state = 'active' LIMIT 1`;
    try {
      expect(await wakesOf(() => revokeIdentitySigningKey({ kid, reason: "identity wake test" }))).toBe(1);
      expect(await wakesOf(() => revokeIdentitySigningKey({ kid: crypto.randomUUID(), reason: "identity wake test" }))).toBe(0);
    } finally {
      await sql`DELETE FROM auth.signing_keys WHERE kid = ${kid}`;
    }
  });
});
