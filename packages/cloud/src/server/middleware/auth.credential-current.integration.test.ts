import { afterAll, expect, test } from "bun:test";
import { Hono } from "hono";
import { withAdminOAuth } from "../../../../../scripts/fixtures/admin-oauth";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { withSingleConnectionSql } from "../../../../../scripts/fixtures/single-connection-sql";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { createSql, sql } from "../../runtime/clients";
import { serviceAccountCredentials } from "../../services/service-account-credentials";
import { createTestSession } from "../../services/session/session.test-fixture";
import { type AuthContext, auth, isRequestCredentialCurrent } from "./auth";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("credential_current");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");

type Admitted = { id: string; headers: Record<string, string> };
const createPerson = async (): Promise<Admitted> => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name) VALUES (${`person-${crypto.randomUUID()}`}, 'local', 'user', 'Mara Lind') RETURNING id`;
  return { id: row!.id, headers: { cookie: `session_token=${await createTestSession(row!.id)}` } };
};
/** A key of a service account, or a personal key of this person. */
const createKey = async (personId: string | null = null): Promise<Admitted> => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
    VALUES (${`Helper ${crypto.randomUUID()}`}, ${personId ? "user_delegated" : "standalone"}, ${personId}::uuid) RETURNING id`;
  const created = await serviceAccountCredentials.createApiToken({ serviceAccountId: row!.id, name: "test", scopes: ["read"] });
  if (!created.ok) throw new Error(created.error.message);
  return { id: row!.id, headers: { authorization: `Bearer ${created.data.token}` } };
};

/**
 * Admits a request and asks inside a transaction, before and after `end`. The transaction holds the only connection, so a
 * question that needed a second one would never be answered.
 */
const askTwice = async (headers: Admitted["headers"], end: (outside: typeof sql) => Promise<unknown>): Promise<boolean[]> => {
  const answers: boolean[] = [];
  const probe = new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/", async (c) => {
    const outside = createSql({ max: 1 });
    try {
      await withSingleConnectionSql((pool) =>
        pool.begin(async (tx) => {
          answers.push(await isRequestCredentialCurrent(c, { db: tx }));
          await end(outside);
          answers.push(await isRequestCredentialCurrent(c, { db: tx }));
        }),
      );
    } finally {
      await outside.close();
    }
    return c.body(null, 204);
  });
  const response = await probe.request("/", { headers: { ...headers, "x-forwarded-for": uniqueCallerAddress() } });
  expect(response.status).toBe(204);
  return answers;
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("a credential that is asked about on the connection of a transaction", () => {
  const lock = (id: string) => (db: typeof sql) => db`UPDATE auth.users SET status = 'locked' WHERE id = ${id}::uuid`;
  const expire = (id: string) => (db: typeof sql) =>
    db`UPDATE auth.users SET account_expires = now() - interval '1 day' WHERE id = ${id}::uuid`;

  test("a session ends with its sign-in and with the account", async () => {
    const signOut = (id: string) => (db: typeof sql) => db`UPDATE auth.session_families SET revoked_at = now() WHERE user_id = ${id}::uuid`;
    for (const end of [lock, expire, signOut]) {
      const { id, headers } = await createPerson();
      expect(await askTwice(headers, end(id))).toEqual([true, false]);
    }
    expect(await askTwice((await createPerson()).headers, lock((await createPerson()).id))).toEqual([true, true]);
  });

  test("a key ends with itself, its service account, and the person behind it", async () => {
    const revoke = (id: string) => (db: typeof sql) =>
      db`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now() WHERE service_account_id = ${id}::uuid`;
    const expireKey = (id: string) => (db: typeof sql) =>
      db`UPDATE auth.service_account_credentials SET expires_at = now() WHERE service_account_id = ${id}::uuid`;
    const disable = (id: string) => (db: typeof sql) => db`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${id}::uuid`;
    for (const end of [revoke, expireKey, disable]) {
      const { id, headers } = await createKey();
      expect(await askTwice(headers, end(id))).toEqual([true, false]);
    }
    for (const end of [lock, expire]) {
      const person = await createPerson();
      expect(await askTwice((await createKey(person.id)).headers, end(person.id))).toEqual([true, false]);
    }
  });

  test("an OAuth token ends with the account", () =>
    withAdminOAuth(async ({ userId, readHeaders }) => {
      expect(await askTwice(readHeaders, async () => {})).toEqual([true, true]);
      expect(await askTwice(readHeaders, lock(userId))).toEqual([true, false]);
    }));
});
