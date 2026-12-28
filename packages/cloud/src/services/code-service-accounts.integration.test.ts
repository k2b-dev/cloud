import { expect, test } from "bun:test";
import { insertCodeAccount } from "../../../../scripts/fixtures/code-account";
import { databaseSuite } from "../../../../scripts/fixtures/test-infra";
import { appAccess } from "../contracts/app-access";
import { sql } from "../runtime/clients";
import { createAccess, getEffectivePermission, getEffectivePermissions, updateAccess } from "../server/services/access";
import { accounts } from "./accounts";
import { directoryShares } from "./accounts/directory-shares";
import * as entities from "./accounts/entities";
import { changeAppAccess } from "./app-access-management";
import { resolveResourceReaders } from "./identity/resource-readers";
import { serviceAccountCredentials } from "./service-account-credentials";
import { serviceAccounts } from "./service-accounts";

const suite = databaseSuite();

suite("code service-account boundaries", () => {
  test("code accounts never gain credentials, admin grants or broader access through ordinary paths", async () => {
    const id = crypto.randomUUID(),
      creatorId = crypto.randomUUID(),
      recipientId = crypto.randomUUID();
    const appId = `code-test-${id}`;
    await sql`INSERT INTO auth.users(id, uid, provider, profile, admin)
      VALUES (${creatorId}::uuid, ${`creator-${id}`}, 'local', 'user', true)`;
    await insertCodeAccount(`app:${id}`, { id });
    await sql`INSERT INTO auth.service_accounts(id, name, kind) VALUES (${recipientId}::uuid, ${`recipient-${id}`}, 'agent')`;
    const actor = await accounts.users.get({ id: creatorId });
    if (!actor) throw new Error("Missing creator");
    const principal = { type: "service_account" as const, serviceAccountId: id };
    const codeAccount = await serviceAccounts.get({ id });
    if (!codeAccount) throw new Error("Missing code account");
    try {
      const refusals = [
        ["directory list", () => directoryShares.list({ actor, recipientId: id, page: 1, perPage: 10 })],
        [
          "directory search",
          () =>
            directoryShares.search({
              actor: { kind: "service_account", serviceAccount: codeAccount, delegatedUser: null, scopes: ["read"] },
              query: {},
            }),
        ],
        ["generic API token", () => serviceAccountCredentials.createApiToken({ serviceAccountId: id, name: "blocked", scopes: null })],
        [
          "standalone API token",
          () => serviceAccountCredentials.createStandaloneApiToken({ serviceAccountId: id, actor, name: "blocked" }),
        ],
        [
          "models-only token",
          () => serviceAccountCredentials.createStandaloneApiToken({ serviceAccountId: id, actor, name: "blocked", access: "models" }),
        ],
        ["resource API token", () => serviceAccountCredentials.createResourceApiToken({ serviceAccountId: id, actor, name: "blocked" })],
        ["normal admin share", () => createAccess({ principal, permission: "admin" })],
        ["directory recipient", () => directoryShares.grant({ actor, recipientId: id, principal: { type: "user", userId: creatorId } })],
        ["directory target", () => directoryShares.grant({ actor, recipientId, principal })],
      ] as const;
      for (const [path, call] of refusals) expect((await call()).ok, path).toBe(false);
      for (const query of [{}, { serviceAccountKinds: ["code" as const] }, { serviceAccountIds: [id] }]) {
        const result = await entities.list({
          visibility: { type: "directory" },
          ownAccountsOf: null,
          kinds: ["service_account"],
          search: id,
          ...query,
        });
        expect(result.items.some((item) => item.kind === "service_account" && item.serviceAccount.id === id)).toBe(false);
      }
      for (const permission of ["read", "write"] as const) {
        const granted = await createAccess({ principal, permission });
        if (!granted.ok) throw new Error(granted.error.message);
        expect(await getEffectivePermission({ accessIds: [granted.data.id], subject: principal })).toBe(permission);
      }
      const request = {
        app: { id: appId, name: "Fixture", access: appAccess.grants() },
        authority: {
          actor: { kind: "user" as const, user: actor },
          accessSubject: { type: "user" as const, userId: actor.id },
          credentialKind: "session" as const,
          scopes: [],
        },
        repair: true,
        change: { action: "grant" as const, principal, permission: "read" as const },
      };
      await sql`UPDATE auth.users SET admin = false WHERE id = ${creatorId}::uuid`;
      await expect(changeAppAccess(request)).rejects.toMatchObject({ status: 403 });
      await sql`UPDATE auth.users SET admin = true WHERE id = ${creatorId}::uuid`;
      // The first saved app access list must retain a person who can manage it.
      await changeAppAccess({
        ...request,
        change: { action: "grant", principal: { type: "user", userId: creatorId }, permission: "admin" },
      });
      const appGrant = await changeAppAccess(request);
      expect(appGrant.entry).toMatchObject({ principal, permission: "read" });
      if (!appGrant.entry) throw new Error("Missing app grant");
      await expect(
        changeAppAccess({ ...request, change: { action: "update", accessId: appGrant.entry.id, permission: "admin" } }),
      ).rejects.toMatchObject({ status: 400 });
      // The storage seam refuses both credential kinds, including direct inserts.
      // Execute rejection probes explicitly: matchers do not start Bun's lazy SQL.
      for (const accountId of [id, recipientId]) {
        if (accountId === id)
          await expect(
            sql`INSERT INTO auth.service_account_credentials
          (service_account_id, name, kind, token_prefix, secret_hash)
          VALUES (${accountId}::uuid, 'blocked', 'api_token', ${crypto.randomUUID()}, 'hash')`.execute(),
          ).rejects.toMatchObject({ errno: "23514" });
        await expect(
          sql`INSERT INTO auth.service_account_credentials
          (service_account_id, name, kind, public_key, fingerprint)
          VALUES (${accountId}::uuid, 'blocked', 'app_key', ${"A".repeat(43)}, ${"a".repeat(32)})`.execute(),
        ).rejects.toMatchObject({
          errno: "23514",
        });
      }
      const ordinary = await serviceAccountCredentials.createApiToken({
        serviceAccountId: recipientId,
        name: "Ordinary token",
        scopes: ["read"],
      });
      if (!ordinary.ok) throw new Error("Expected an ordinary machine credential");
      await expect(sql`UPDATE auth.service_accounts SET kind = 'code' WHERE id = ${recipientId}::uuid`.execute()).rejects.toMatchObject({
        errno: "23514",
      });
      await expect(
        sql`UPDATE auth.service_account_credentials SET service_account_id = ${id}::uuid
        WHERE id = ${ordinary.data.credential.id}::uuid`.execute(),
      ).rejects.toMatchObject({ errno: "23514" });
      const credentials = await sql`SELECT id FROM auth.service_account_credentials WHERE service_account_id = ${id}::uuid`;
      expect(credentials).toHaveLength(0);
      const listed = await serviceAccounts.listStandalone({ search: id });
      expect(listed.items.some((account) => account.id === id)).toBe(false);
    } finally {
      await sql`DELETE FROM auth.access WHERE id IN (SELECT access_id FROM auth.app_access WHERE app_id = ${appId})`;
      await sql`DELETE FROM auth.app_access_state WHERE app_id = ${appId}`;
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${id}::uuid, ${recipientId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id = ${creatorId}::uuid`;
    }
  });

  test("single resolvers and batched resource readers use the exact code account grant and only read what is public", async () => {
    const id = crypto.randomUUID(),
      otherId = crypto.randomUUID(),
      groupId = crypto.randomUUID();
    const accessIds: string[] = [];
    await sql`INSERT INTO auth.groups(id, cn, name, provider) VALUES (${groupId}::uuid, ${id}, 'Fixture', 'local')`;
    // Even a stale membership row must never make a code account a group recipient.
    await insertCodeAccount(`app:${id}`, { id, groupId });
    await insertCodeAccount(`app:${otherId}`, { id: otherId });
    const principal = { type: "service_account" as const, serviceAccountId: id };
    try {
      const ambient = await sql<{ id: string }[]>`INSERT INTO auth.access(group_id, service_account_id, authenticated_only, permission)
        VALUES (NULL, NULL, true, 'admin'), (${groupId}::uuid, NULL, false, 'admin'), (NULL, ${otherId}::uuid, false, 'write') RETURNING id`;
      accessIds.push(...ambient.map((row) => row.id));
      // Older callers that name only the account ask for its own entry alone.
      const check = async (expected: "none" | "read" | "write", direct = expected) => {
        expect(await getEffectivePermission({ accessIds, subject: principal })).toBe(expected);
        expect(await getEffectivePermission({ accessIds, serviceAccountId: id })).toBe(direct);
        const readers = await resolveResourceReaders([principal]);
        expect(readers).toHaveLength(1);
        expect(await getEffectivePermissions({ accessIds, subjects: readers.map((reader) => reader.subject) })).toEqual([expected]);
      };
      await check("none");
      const [open] = await sql<{ id: string }[]>`INSERT INTO auth.access(permission) VALUES ('admin') RETURNING id`;
      if (!open) throw new Error("Missing public grant");
      accessIds.push(open.id);
      await check("read", "none");
      const [own] = await sql<
        { id: string }[]
      >`INSERT INTO auth.access(service_account_id, permission) VALUES (${id}::uuid, 'write') RETURNING id`;
      if (!own) throw new Error("Missing direct code grant");
      accessIds.push(own.id);
      await check("write");
      expect((await updateAccess({ id: own.id, permission: "admin" })).ok).toBe(false);
      await sql`DELETE FROM auth.access WHERE id = ${own.id}::uuid`;
      await check("read", "none");
    } finally {
      for (const accessId of accessIds) await sql`DELETE FROM auth.access WHERE id = ${accessId}::uuid`;
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${id}::uuid, ${otherId}::uuid)`;
      await sql`DELETE FROM auth.groups WHERE id = ${groupId}::uuid`;
    }
  });

  test("code accounts can never receive admin grants through inserts, upgrades, reassignment or account transitions", async () => {
    const codeId = crypto.randomUUID(),
      agentId = crypto.randomUUID();
    await insertCodeAccount(`app:${codeId}`, { id: codeId });
    await sql`INSERT INTO auth.service_accounts(id, name, kind) VALUES (${agentId}::uuid, ${`agent-${agentId}`}, 'agent')`;
    try {
      await expect(
        sql`INSERT INTO auth.access(service_account_id, permission)
        VALUES (${codeId}::uuid, 'admin')`.execute(),
      ).rejects.toMatchObject({ errno: "23514" });
      const [codeGrant] = await sql<{ id: string }[]>`INSERT INTO auth.access(service_account_id, permission)
        VALUES (${codeId}::uuid, 'write') RETURNING id`;
      const [agentGrant] = await sql<{ id: string }[]>`INSERT INTO auth.access(service_account_id, permission)
        VALUES (${agentId}::uuid, 'admin') RETURNING id`;
      if (!codeGrant || !agentGrant) throw new Error("Missing fixture grants");
      await expect(sql`UPDATE auth.access SET permission = 'admin' WHERE id = ${codeGrant.id}::uuid`.execute()).rejects.toMatchObject({
        errno: "23514",
      });
      await expect(
        sql`UPDATE auth.access SET service_account_id = ${codeId}::uuid WHERE id = ${agentGrant.id}::uuid`.execute(),
      ).rejects.toMatchObject({ errno: "23514" });
      // The account of an agent has `admin`, so nothing may start to look after it.
      await expect(
        sql`UPDATE auth.service_accounts SET kind = 'code', name = ${`code:app:${agentId}`}, owned_by_type = 'cloud.app', owned_by_id = ${agentId},
          managed_by_app = 'core', managed_for_type = 'core.code', managed_for_id = ${agentId} WHERE id = ${agentId}::uuid`.execute(),
      ).rejects.toMatchObject({ errno: "23514", message: expect.stringContaining("admin") });
      expect(await sql<{ permission: string }[]>`SELECT permission FROM auth.access WHERE id = ${codeGrant.id}::uuid`).toEqual([
        { permission: "write" },
      ]);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id IN (${codeId}::uuid, ${agentId}::uuid)`;
    }
  });

  test("deleting the creator preserves the code account and mandate with a null creator", async () => {
    const id = crypto.randomUUID(),
      creatorId = crypto.randomUUID();
    await sql`INSERT INTO auth.users(id, uid, provider, profile) VALUES (${creatorId}::uuid, ${id}, 'local', 'user')`;
    await sql`INSERT INTO auth.service_accounts(id, name, kind, created_by) VALUES (${id}::uuid, ${`code:app:${id}`}, 'code', ${creatorId}::uuid)`;
    try {
      await sql`INSERT INTO auth.mandates(subject_kind, subject_service_account_id, owner_app_id, workload_type, workload_id, policy, created_by_user_id)
        VALUES ('service_account', ${id}::uuid, 'core', 'code.version', ${id}, '{"version":1}'::jsonb, ${creatorId}::uuid)`;
      await sql`DELETE FROM auth.users WHERE id = ${creatorId}::uuid`;
      expect(await serviceAccounts.get({ id })).toMatchObject({ id, kind: "code", createdBy: null });
      const rows = await sql<
        { created_by_user_id: string | null }[]
      >`SELECT created_by_user_id FROM auth.mandates WHERE subject_service_account_id = ${id}::uuid`;
      expect(rows).toEqual([{ created_by_user_id: null }]);
    } finally {
      await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
      await sql`DELETE FROM auth.users WHERE id = ${creatorId}::uuid`;
    }
  });
});
