import { afterAll, afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { Hono } from "hono";
import { SignJWT } from "jose";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { withSingleConnectionSql } from "../../../../../scripts/fixtures/single-connection-sql";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import { createSql, sql } from "../../runtime/clients";
import { clearIdentityKeyCachesForTest, prepareIdentitySigner } from "../../services/identity/key-ring";
import { getIdentityRuntimeConfig } from "../../services/identity/runtime-config";
import { clearSessionVerifierCachesForTest } from "../../services/identity/session-token";
import { clearOAuthVerifierCachesForTest } from "../../services/oauth-tokens";
import { EMERGENCY_ADMIN_UID } from "../../services/providers/local/constants";
import { serviceAccountCredentials } from "../../services/service-account-credentials";
import { createTestSession } from "../../services/session/session.test-fixture";
import { sharedWorkstationIdleSeconds } from "../../services/session/shared-workstation";
import { encryptValue } from "../../services/settings/crypto";
import { type AuthContext, auth, isRequestCredentialCurrent } from "./auth";

if (testInfra.database && testInfra.nats && testInfra.valkey) {
  const database = await useMigratedDatabase("credential_current");
  afterAll(() => database.drop());
}
await import("../../../../../scripts/fixtures/authorization-preload");
setDefaultTimeout(30_000);

type Subject = { person: string; account: string; headers: Record<string, string> };
const NOBODY = "00000000-0000-4000-8000-000000000000";

const createPerson = async (db: typeof sql = sql): Promise<string> => {
  const [row] = await db<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name)
    VALUES (${`person-${crypto.randomUUID()}`}, 'local', 'user', 'Mara Lind') RETURNING id`;
  return row!.id;
};
const createAccount = async (person: string | null): Promise<string> => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
    VALUES (${`Helper ${crypto.randomUUID()}`}, ${person ? "user_delegated" : "standalone"}, ${person}::uuid) RETURNING id`;
  return row!.id;
};
const withKey = async (account: string) => {
  const created = await serviceAccountCredentials.createApiToken({ serviceAccountId: account, name: "test", scopes: ["read"] });
  if (!created.ok) throw new Error(created.error.message);
  return { authorization: `Bearer ${created.data.token}` };
};
const withToken = async (claims: Record<string, unknown>) => {
  const signer = await prepareIdentitySigner("oauth");
  const { issuer } = await getIdentityRuntimeConfig();
  const token = await new SignJWT({ token_use: "access", client_id: "cloud-cli", scope: "read", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
    .setIssuer(issuer)
    .setAudience("cloud")
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signer.key);
  return { authorization: `Bearer ${token}` };
};

const subjects = {
  session: async () => {
    const person = await createPerson();
    return { person, account: NOBODY, headers: { cookie: `session_token=${await createTestSession(person)}` } };
  },
  key: async () => {
    const account = await createAccount(null);
    return { person: NOBODY, account, headers: await withKey(account) };
  },
  "personal key": async () => {
    const person = await createPerson();
    const account = await createAccount(person);
    return { person, account, headers: await withKey(account) };
  },
  "OAuth of a person": async () => {
    const person = await createPerson();
    const [row] = await sql<{ auth_epoch: string }[]>`SELECT auth_epoch FROM auth.users WHERE id = ${person}::uuid`;
    return { person, account: NOBODY, headers: await withToken({ sub: person, id: person, auth_epoch: Number(row!.auth_epoch) }) };
  },
  "OAuth of a service account": async () => {
    const account = await createAccount(null);
    return { person: NOBODY, account, headers: await withToken({ sub: account, service_account_id: account }) };
  },
  "OAuth of a personal service account": async () => {
    const person = await createPerson();
    const account = await createAccount(person);
    return { person, account, headers: await withToken({ sub: account, service_account_id: account }) };
  },
} satisfies Record<string, () => Promise<Subject>>;

/** What happens between admission and the second question. `clock_timestamp()` is later than the beginning of the transaction. */
type End = (db: typeof sql, subject: Subject) => Promise<unknown>;
const ends = {
  "the account is locked": (db, { person }) => db`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid`,
  "the account expires": (db, { person }) => db`UPDATE auth.users SET account_expires = clock_timestamp() WHERE id = ${person}::uuid`,
  "the account gets a new auth_epoch": (db, { person }) => db`UPDATE auth.users SET auth_epoch = auth_epoch + 1 WHERE id = ${person}::uuid`,
  "the account becomes the emergency account": (db, { person }) =>
    db`UPDATE auth.users SET uid = ${EMERGENCY_ADMIN_UID} WHERE id = ${person}::uuid`,
  "accounts of this kind are switched off": async (db) =>
    db`INSERT INTO settings.entries (key, value) VALUES ('user.category.login.enabled', ${await encryptValue(false)})`,
  "the person signs out": (db, { person }) =>
    db`UPDATE auth.session_families SET revoked_at = now(), revocation_reason = 'logout' WHERE user_id = ${person}::uuid`,
  "the session expires": (db, { person }) =>
    db`UPDATE auth.session_families SET expires_at = clock_timestamp() WHERE user_id = ${person}::uuid`,
  "nobody uses the session until its limit": async (db, { person }) =>
    db`UPDATE auth.session_families SET last_input_at = clock_timestamp() - ${await sharedWorkstationIdleSeconds({ cacheMissDb: db })} * interval '1 second'
      WHERE user_id = ${person}::uuid`,
  "the signing keys are revoked": async (db) => {
    await db`UPDATE auth.signing_keys SET state = 'revoked', revoked_at = now(), revoke_reason = 'test' WHERE state <> 'revoked'`;
    // Public keys may be cached for some minutes. What counts here is the answer without that cache.
    clearOAuthVerifierCachesForTest();
    clearSessionVerifierCachesForTest();
  },
  "the key is revoked": (db, { account }) =>
    db`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now() WHERE service_account_id = ${account}::uuid`,
  "the key expires": (db, { account }) =>
    db`UPDATE auth.service_account_credentials SET expires_at = clock_timestamp() WHERE service_account_id = ${account}::uuid`,
  "the service account is disabled": (db, { account }) =>
    db`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${account}::uuid`,
  "the service account may hold no credentials": (db, { account }) =>
    db.begin(async (tx) => {
      // The trigger refuses this change while there is a key. The check must not depend on it.
      await tx`ALTER TABLE auth.service_accounts DISABLE TRIGGER service_account_credential_transition`;
      await tx`UPDATE auth.service_accounts SET kind = 'code', delegated_user_id = NULL WHERE id = ${account}::uuid`;
      await tx`ALTER TABLE auth.service_accounts ENABLE TRIGGER service_account_credential_transition`;
    }),
  "another account is locked": async (db) => db`UPDATE auth.users SET status = 'locked' WHERE id = ${await createPerson(db)}::uuid`,
} satisfies Record<string, End>;

const [works, ended] = [true, false];
const table: [keyof typeof ends, Partial<Record<keyof typeof subjects, boolean>>][] = [
  [
    "the account is locked",
    { session: ended, "personal key": ended, "OAuth of a person": ended, "OAuth of a personal service account": ended },
  ],
  [
    "the account expires",
    { session: ended, "personal key": ended, "OAuth of a person": ended, "OAuth of a personal service account": ended },
  ],
  [
    "the account gets a new auth_epoch",
    { session: ended, "personal key": works, "OAuth of a person": ended, "OAuth of a personal service account": works },
  ],
  [
    "the account becomes the emergency account",
    { session: ended, "personal key": ended, "OAuth of a person": ended, "OAuth of a personal service account": ended },
  ],
  [
    "accounts of this kind are switched off",
    {
      session: ended,
      key: works,
      "personal key": ended,
      "OAuth of a person": ended,
      "OAuth of a service account": works,
      "OAuth of a personal service account": ended,
    },
  ],
  ["the person signs out", { session: ended, "personal key": works, "OAuth of a person": works }],
  ["the session expires", { session: ended }],
  ["nobody uses the session until its limit", { session: ended }],
  [
    "the signing keys are revoked",
    {
      session: ended,
      key: works,
      "personal key": works,
      "OAuth of a person": ended,
      "OAuth of a service account": ended,
      "OAuth of a personal service account": ended,
    },
  ],
  ["the key is revoked", { key: ended, "personal key": ended }],
  ["the key expires", { key: ended, "personal key": ended }],
  [
    "the service account is disabled",
    { key: ended, "personal key": ended, "OAuth of a service account": ended, "OAuth of a personal service account": ended },
  ],
  [
    "the service account may hold no credentials",
    { key: ended, "personal key": ended, "OAuth of a service account": ended, "OAuth of a personal service account": ended },
  ],
  [
    "another account is locked",
    {
      session: works,
      key: works,
      "personal key": works,
      "OAuth of a person": works,
      "OAuth of a service account": works,
      "OAuth of a personal service account": works,
    },
  ],
];

/** Admits a request with these headers and lets `ask` ask about it. */
const admitted = async (headers: Subject["headers"], ask: (current: (db?: typeof sql) => Promise<boolean>) => Promise<unknown>) => {
  const probe = new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/", async (c) => {
    await ask((db) => (db ? isRequestCredentialCurrent(c, { db }) : isRequestCredentialCurrent(c)));
    return c.body(null, 204);
  });
  const response = await probe.request("/", { headers: { ...headers, "x-forwarded-for": uniqueCallerAddress() } });
  expect(response.status).toBe(204);
};

/** The answers before and after `end`, which another connection commits. */
const askTwice = async (way: "without db" | "with db", subject: Subject, end: End): Promise<boolean[]> => {
  const answers: boolean[] = [];
  const outside = createSql({ max: 1 });
  try {
    await admitted(subject.headers, async (current) => {
      const twice = async (db?: typeof sql) => {
        answers.push(await current(db));
        await end(outside, subject);
        answers.push(await current(db));
      };
      // The transaction has the only connection, so a question that needed a second one would never be answered.
      if (way === "with db") await withSingleConnectionSql((pool) => pool.begin(twice));
      else await twice();
    });
  } finally {
    await outside.close();
  }
  return answers;
};

suiteFor(
  "database",
  "nats",
  "valkey",
)("whether the credential of a request still works", () => {
  afterEach(async () => {
    await sql`DELETE FROM settings.entries WHERE key = 'user.category.login.enabled'`;
    await sql`UPDATE auth.users SET uid = ${`former-${crypto.randomUUID()}`} WHERE uid = ${EMERGENCY_ADMIN_UID}`;
    clearIdentityKeyCachesForTest();
    clearOAuthVerifierCachesForTest();
    clearSessionVerifierCachesForTest();
  });

  for (const way of ["without db", "with db"] as const)
    for (const [end, expected] of table)
      for (const [kind, answer] of Object.entries(expected))
        test(`${way}, ${kind}: ${end}`, async () => {
          const subject = await subjects[kind as keyof typeof subjects]();
          expect(await askTwice(way, subject, ends[end])).toEqual([works, answer]);
        });

  test("a transaction that does not see what others commit is refused", async () => {
    for (const create of [subjects.session, subjects.key, subjects["OAuth of a person"]])
      for (const level of ["repeatable read", "serializable"])
        await admitted((await create()).headers, (current) =>
          sql.begin(`isolation level ${level}`, async (tx) => {
            await expect(current(tx)).rejects.toThrow("READ COMMITTED");
          }),
        );
  });
});
