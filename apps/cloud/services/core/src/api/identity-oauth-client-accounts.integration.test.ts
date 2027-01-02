// Which service accounts an OAuth client may act as: one row for every sort of account that Cloud can hold, and the token
// that a client with this account gets. A client that exists keeps its account, its scopes and its audiences.

import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPair, jwtVerify } from "jose";
import { giveOldCodeAccountName, insertCodeAccount } from "../../../../../../scripts/fixtures/code-account";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../../scripts/fixtures/test-infra";

if (testInfra.database) {
  const database = await useMigratedDatabase("oauth_client_accounts");
  afterAll(() => database.drop());
}
const { sql } = await import("@k2b/cloud");
const { createIdentityOAuthIssuanceRoutes } = await import("./identity-oauth-issuance");

const ISSUER = "https://cloud.example.test";
type Binding = { app_id: string | null; resource_type: string | null; resource_id: string | null };
const NOTHING: Binding = { app_id: null, resource_type: null, resource_id: null };
const MAILBOX: Binding = { app_id: "mail", resource_type: "mailbox", resource_id: "inbox" };
const appAccount = (app: string): Binding => ({ app_id: app, resource_type: "cloud.app", resource_id: app });

const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The account is missing");
  return id;
};
/** An account as the older columns describe it; the database adds its owner, its access and its manager. */
const older = async (kind: string, binding: Binding = NOTHING) =>
  idOf(
    await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
    VALUES (${`Fixture ${crypto.randomUUID()}`}, ${kind}, ${binding.app_id}, ${binding.resource_type}, ${binding.resource_id}) RETURNING id`,
  );
const person = async () =>
  idOf(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${`client-${crypto.randomUUID()}`}, 'local', 'user', 'Anna Example') RETURNING id`,
  );
/** Leaves only the older kind and the name, as for Code that was deleted. */
const codeIsGone = (id: string) =>
  sql.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`;
    await tx`UPDATE auth.service_accounts SET managed_by_app = NULL, managed_for_type = NULL, managed_for_id = NULL WHERE id = ${id}::uuid`;
  });
const oldCode = async () => {
  const { id } = await insertCodeAccount(`inventory.item:${crypto.randomUUID()}`);
  await giveOldCodeAccountName(id);
  return id;
};

/** `token`: what the token says about the account, or null for an account without one. */
const ACCOUNTS: { name: string; add: () => Promise<string>; token: ({ service_account_kind: string } & Binding) | null }[] = [
  {
    name: "of the organization, for a program",
    add: () => older("standalone"),
    token: { service_account_kind: "standalone", ...NOTHING },
  },
  { name: "of the organization, for an agent", add: () => older("agent"), token: { service_account_kind: "agent", ...NOTHING } },
  {
    name: "of an object",
    add: () => older("resource_bound", MAILBOX),
    token: { service_account_kind: "resource_bound", ...MAILBOX },
  },
  {
    name: "of an object, taken over by its app",
    add: async () => {
      // The app names its object with another type and ID than before.
      const id = await older("resource_bound", { ...MAILBOX, resource_type: "old_mailbox", resource_id: crypto.randomUUID() });
      await sql`UPDATE auth.service_accounts SET resource_type = ${MAILBOX.resource_type}, resource_id = ${MAILBOX.resource_id},
          owned_by_type = ${`${MAILBOX.app_id}.${MAILBOX.resource_type}`}, owned_by_id = ${MAILBOX.resource_id}, taken_over_at = now()
        WHERE id = ${id}::uuid`;
      return id;
    },
    token: { service_account_kind: "resource_bound", ...MAILBOX },
  },
  {
    name: "with which an app signs in",
    add: () => older("resource_bound", appAccount("inventory")),
    token: { service_account_kind: "resource_bound", ...appAccount("inventory") },
  },
  {
    name: "of an app that has another one to sign in",
    add: async () => {
      await older("resource_bound", appAccount("second"));
      return older("resource_bound", appAccount("second"));
    },
    token: { service_account_kind: "resource_bound", ...appAccount("second") },
  },
  {
    name: "that an app keeps for an object",
    add: async () =>
      idOf(
        await sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id, owned_by_type, owned_by_id,
          account_access, managed_by_app, managed_for_type, managed_for_id)
        VALUES ('Fixture automation', 'resource_bound', 'inventory', 'item', 'item-1', 'inventory.item', 'item-1',
          'own', 'inventory', 'inventory.automation', 'automation-1') RETURNING id`,
      ),
    token: null,
  },
  {
    name: "of a person, with rights of its own",
    add: async () =>
      idOf(
        await sql`INSERT INTO auth.service_accounts (name, owned_by_user_id, account_access)
        VALUES ('Fixture program', ${await person()}::uuid, 'own') RETURNING id`,
      ),
    token: null,
  },
  {
    name: "with all rights of a person",
    add: async () =>
      idOf(
        await sql`INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
        VALUES ('Fixture key', 'user_delegated', ${await person()}::uuid) RETURNING id`,
      ),
    token: null,
  },
  { name: "of Code at an object", add: async () => (await insertCodeAccount("inventory.item:item-2")).id, token: null },
  { name: "of Code of an app", add: async () => (await insertCodeAccount("app:inventory")).id, token: null },
  {
    name: "of Code that was deleted",
    add: async () => {
      const { id } = await insertCodeAccount("inventory.item:item-3");
      await codeIsGone(id);
      return id;
    },
    token: null,
  },
  { name: "of old Code without an owner", add: oldCode, token: null },
  {
    name: "of old Code without an owner that was deleted",
    add: async () => {
      const id = await oldCode();
      await codeIsGone(id);
      return id;
    },
    token: null,
  },
];

suiteFor("database")("the account of an OAuth client", () => {
  let request: (serviceAccountId: string) => Promise<{ status: number; clientId: string; payload: Record<string, unknown> | null }>;

  beforeAll(async () => {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    const routes = createIdentityOAuthIssuanceRoutes({
      recordLegacy: async () => {},
      authenticate: () => true,
      issuer: async () => ISSUER,
      withActiveSigner: async (_purpose, callback) =>
        sql.begin((db) =>
          callback({ kid: crypto.randomUUID(), key: privateKey, signUntil: new Date(Date.now() + 60_000), issuer: ISSUER }, db),
        ),
    });
    request = async (serviceAccountId) => {
      const clientId = `client-${crypto.randomUUID()}`;
      const [grantId, nonce] = [crypto.randomUUID(), crypto.randomUUID()];
      await sql`INSERT INTO oauth.clients
          (name, client_id, redirect_uris, scopes, audiences, service_account_id, allowed_profiles, access_mode, registration_kind, is_public)
        VALUES (${clientId}, ${clientId}, ARRAY[]::text[], ARRAY['read', 'write', 'admin'], ARRAY['cloud'], ${serviceAccountId}::uuid,
          ARRAY['user'], 'profiles', 'managed', false)`;
      await sql`INSERT INTO oauth.client_credentials_authority_grants (id, nonce, client_id, scopes, audiences)
        VALUES (${grantId}::uuid, ${nonce}::uuid, ${clientId}, ARRAY['read', 'write'], ARRAY['cloud', ${clientId}])`;
      const response = await routes.request("/oauth/token", {
        method: "POST",
        headers: { authorization: "Bearer broker", "content-type": "application/json" },
        body: JSON.stringify({
          tokens: [{ kind: "service_access", grant: { kind: "client_credentials", grantId, nonce }, expiresIn: 3_600 }],
        }),
      });
      const body = (await response.json()) as { tokens?: string[] };
      const token = body.tokens?.[0];
      return {
        status: response.status,
        clientId,
        payload: token ? { ...(await jwtVerify(token, publicKey, { issuer: ISSUER, audience: clientId })).payload } : null,
      };
    };
  });

  for (const { name, add, token } of ACCOUNTS)
    test(`${name}: ${token ? "a token for exactly this account" : "no token"}`, async () => {
      const id = await add();
      const answer = await request(id);
      if (!token) return expect(answer).toMatchObject({ status: 403, payload: null });
      expect(answer.status).toBe(200);
      expect(answer.payload).toMatchObject({
        sub: id,
        principal_type: "service_account",
        service_account_id: id,
        client_id: answer.clientId,
        scope: "read write",
        aud: ["cloud", answer.clientId],
        ...token,
      });

      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${id}::uuid`;
      expect(await request(id)).toMatchObject({ status: 403, payload: null });
    });

  test("an account that waits for its app gets no token", async () => {
    const id = await older("resource_bound", { ...MAILBOX, resource_id: "archive" });
    await sql`UPDATE auth.service_accounts SET awaits_app = true, status = 'waiting' WHERE id = ${id}::uuid`;
    expect(await request(id)).toMatchObject({ status: 403, payload: null });
  });
});
