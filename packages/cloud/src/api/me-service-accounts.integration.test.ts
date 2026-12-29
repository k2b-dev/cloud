import { afterAll, expect, test } from "bun:test";
import { SignJWT } from "jose";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import { CreatePersonServiceAccountResponseSchema, ListPersonServiceAccountsResponseSchema } from "../contracts/shared";
import { sql } from "../runtime/clients";
import { accounts } from "../services/accounts";
import { signInvocationToken } from "../services/identity/invocation-token";
import { prepareIdentitySigner } from "../services/identity/key-ring";
import { getIdentityRuntimeConfig } from "../services/identity/runtime-config";
import { serviceAccountCredentials } from "../services/service-account-credentials";
import { serviceAccounts } from "../services/service-accounts";
import { session } from "../services/session";
import { createTestAppSession, createTestSession } from "../services/session/session.test-fixture";
import me from "./me";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("me_service_accounts");
  afterAll(() => database.drop());
}
await import("../../../../scripts/fixtures/authorization-preload");

const PATH = "/service-accounts";
const person = async ({ name = "Anna Beispiel", admin = false, uid = `me-account-${crypto.randomUUID()}` } = {}) => {
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
    VALUES (${uid}, 'local', 'user', ${name}, ${admin}) RETURNING id`;
  const user = await accounts.users.get({ id: row!.id });
  if (!user) throw new Error("Missing fixture account");
  const token = await createTestSession(user.id, undefined, uid === "admin" ? "admin_token" : "password");
  const signedIn = await session.authenticate(token);
  if (!signedIn) throw new Error("Missing fixture session");
  return { user, token, browserSignIn: { userId: user.id, sid: signedIn.data.sid } };
};
const send = (method: string, path: string, token: string | null, body?: unknown, language = "en") =>
  me.request(path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      "accept-language": language,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const create = (token: string | null, body: Record<string, unknown> = {}, language?: string) =>
  send("POST", PATH, token, { access: "own", name: "Backup", ...body }, language);
/** The whole answer: a field that the contract does not name fails here, too. */
const exactly = <T>(schema: { parse: (body: unknown) => T }, body: unknown): T => {
  const answer = schema.parse(body);
  expect(body).toEqual(answer);
  return answer;
};
const created = async (token: string, body?: Record<string, unknown>) => {
  const answer = await create(token, body);
  expect(answer.status).toBe(201);
  return exactly(CreatePersonServiceAccountResponseSchema, await answer.json());
};
const list = async (token: string) => {
  const answer = await send("GET", PATH, token);
  expect(answer.status).toBe(200);
  return exactly(ListPersonServiceAccountsResponseSchema, await answer.json()).items;
};
/** Everything that a creation writes for this person, and what the audit log claims about it. */
const written = async (userId: string) => {
  const [row] = await sql<{ accounts: number; keys: number; successes: number }[]>`
    SELECT (SELECT count(*)::int FROM auth.service_accounts WHERE owned_by_user_id = ${userId}::uuid) AS accounts,
      (SELECT count(*)::int FROM auth.service_account_credentials WHERE created_by = ${userId}::uuid) AS keys,
      (SELECT count(*)::int FROM audit.events WHERE actor_user_id = ${userId}::uuid AND outcome = 'allowed'
        AND action LIKE 'service_account%create') AS successes`;
  return row!;
};
const audited = (userId: string, action: string) =>
  sql<{ outcome: string; access: string | null }[]>`SELECT outcome, metadata->>'access' AS access FROM audit.events
    WHERE actor_user_id = ${userId}::uuid AND action = ${action} ORDER BY id`;

suiteFor(
  "database",
  "valkey",
  "nats",
)("the service accounts of a person", () => {
  test("the route creates one only for a browser that the person has just confirmed", async () => {
    const anna = await person();
    const personal = await serviceAccountCredentials.createUserApiToken({ ...anna, name: "Personal key" });
    if (!personal.ok) throw new Error(personal.error.message);
    const own = await created(anna.token, { name: "First" });
    const phone = await createTestAppSession(anna.user.id);
    const [row] = await sql<{ auth_epoch: string }[]>`SELECT auth_epoch FROM auth.users WHERE id = ${anna.user.id}::uuid`;
    const signer = await prepareIdentitySigner("oauth");
    const oauth = await new SignJWT({
      token_use: "access",
      client_id: "cloud-cli",
      id: anna.user.id,
      auth_epoch: Number(row!.auth_epoch),
      scope: "read write",
    })
      .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
      .setIssuer((await getIdentityRuntimeConfig()).issuer)
      .setAudience("cloud")
      .setSubject(anna.user.id)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(signer.key);
    const passedOn = await signInvocationToken({
      targetAppId: "core",
      callingAppId: "assistant",
      operation: "capability.query:accounts",
      schemaHash: null,
      authority: {
        sub: anna.user.id,
        principal_type: "user",
        access_subject_type: "user",
        access_subject_id: anna.user.id,
        credential_kind: "session",
        scopes: [],
      },
    });
    const old = await person();
    await sql`UPDATE auth.session_families SET issued_at = now() - interval '11 minutes' WHERE sid = ${old.browserSignIn.sid}::uuid`;

    const before = await written(anna.user.id);
    expect(before).toEqual({ accounts: 2, keys: 2, successes: 2 });
    const refusals: [string, string | null, number, string | null][] = [
      ["a personal key", personal.data.token, 403, "BROWSER_SIGN_IN_REQUIRED"],
      ["an OAuth sign-in", oauth, 403, "BROWSER_SIGN_IN_REQUIRED"],
      ["the Cloud app on a phone", phone.token, 403, "BROWSER_SIGN_IN_REQUIRED"],
      ["a browser that signed in long ago", old.token, 403, "REAUTHENTICATE"],
      ["the key of such an account", own.token, 403, null],
      ["a call that an app passes on", passedOn.token, 401, null],
      ["nobody", null, 401, null],
    ];
    for (const [way, token, status, code] of refusals) {
      const answer = await create(token);
      expect(answer.status, way).toBe(status);
      const body = await answer.json();
      if (code) expect(body, way).toMatchObject({ code });
      // The same answer as for a personal key, so nobody finds a weaker door.
      const neighbor = await send("POST", "/api-keys", token, { name: "Backup" });
      expect({ status: neighbor.status, body: await neighbor.json() }, way).toEqual({ status, body });
    }
    expect(await (await create(old.token, {}, "de")).json()).toMatchObject({ message: "Zur Bestätigung der Identität erneut anmelden." });
    expect(await written(anna.user.id)).toEqual(before);
    expect(await written(old.user.id)).toEqual({ accounts: 0, keys: 0, successes: 0 });
    // The log names a refusal by what was asked for, not as a key with full access.
    expect(await audited(old.user.id, "service_account_credential.create")).toContainEqual({ outcome: "denied", access: "own" });

    for (const token of [personal.data.token, phone.token, own.token, passedOn.token, null])
      expect([401, 403]).toContain((await send("DELETE", `${PATH}/${own.account.id}/keys/${own.account.key!.id}`, token)).status);
    expect((await list(anna.token))[0]?.key?.id).toBe(own.account.key!.id);
  });

  test("the emergency account gets none", async () => {
    const emergency = await person({ uid: "admin", admin: true });
    const answer = await create(emergency.token);
    expect(answer.status).toBe(403);
    expect(await answer.json()).toMatchObject({ code: "SIGN_IN_METHOD_UNAVAILABLE" });
    expect(await written(emergency.user.id)).toEqual({ accounts: 0, keys: 0, successes: 0 });
  });

  test("account and key come together, without any access, and the log says that the account has rights of its own", async () => {
    const anna = await person();
    const { account, token } = await created(anna.token, { name: "  Backup  ", expiresAt: "2999-01-01T00:00:00.000Z" });
    // The key has no scopes, and the answer does not claim any.
    expect(account).toEqual({
      id: expect.any(String),
      name: "Backup",
      access: "own",
      status: "active",
      createdAt: expect.any(String),
      key: {
        id: expect.any(String),
        serviceAccountId: account.id,
        name: "Backup",
        kind: "api_token",
        status: "active",
        state: "active",
        tokenPrefix: expect.any(String),
        expiresAt: "2999-01-01T00:00:00.000Z",
        lastUsedAt: null,
        createdBy: anna.user.id,
        createdAt: account.createdAt,
        revokedAt: null,
        revokedBy: null,
      },
    });
    expect(await list(anna.token)).toEqual([account]);
    expect(JSON.stringify(await list(anna.token))).not.toContain(token);
    expect(await serviceAccounts.get({ id: account.id })).toMatchObject({
      kind: null,
      access: "own",
      owner: { kind: "person", userId: anna.user.id },
      delegatedUserId: null,
      managedBy: null,
    });
    const [stored] = await sql<{ scopes: string[] | null; grants: number }[]>`SELECT scopes,
      (SELECT count(*)::int FROM auth.access WHERE service_account_id = ${account.id}::uuid) AS grants
      FROM auth.service_account_credentials WHERE id = ${account.key!.id}::uuid`;
    expect(stored).toEqual({ scopes: null, grants: 0 });
    expect(await audited(anna.user.id, "service_account_credential.create")).toEqual([{ outcome: "allowed", access: "own" }]);
    // The page "API keys" and `cld` call every entry of that list a key with full access.
    expect(await (await send("GET", "/api-keys", anna.token)).json()).toEqual({ items: [] });
    expect((await send("DELETE", `/api-keys/${account.key!.id}`, anna.token)).status).toBe(404);
    expect(await list(anna.token)).toEqual([account]);
  });

  test("a wrong request writes nothing, and names may repeat", async () => {
    const anna = await person();
    const none = { accounts: 0, keys: 0, successes: 0 };
    for (const body of [
      { access: "owner" },
      { access: undefined },
      { name: "" },
      { name: "   " },
      { name: "n".repeat(121) },
      { expiresAt: "tomorrow" },
      { expiresAt: "2020-01-01T00:00:00.000Z" },
    ]) {
      expect((await create(anna.token, body)).status, JSON.stringify(body)).toBe(400);
      expect(await written(anna.user.id), JSON.stringify(body)).toEqual(none);
    }
    await created(anna.token, { name: "n".repeat(120) });
    const same = await Promise.all([1, 2].map(() => created(anna.token, { name: "Same name" })));
    expect(new Set(same.map(({ account }) => account.id)).size).toBe(2);
    expect(await written(anna.user.id)).toEqual({ accounts: 3, keys: 3, successes: 3 });
    expect((await list(anna.token)).map((account) => account.name).sort()).toEqual(["Same name", "Same name", "n".repeat(120)].sort());
  });

  test("over the routes, only the person sees the account and ends its key, and the account stays", async () => {
    const [anna, jonas, administrator] = [await person(), await person({ name: "Jonas" }), await person({ admin: true })];
    const { account, token } = await created(anna.token);
    const path = `${PATH}/${account.id}/keys/${account.key!.id}`;
    const missing = await send("DELETE", `${PATH}/${crypto.randomUUID()}/keys/${crypto.randomUUID()}`, jonas.token);
    const unknown = { status: missing.status, body: await missing.json() };
    expect(unknown.status).toBe(404);
    for (const other of [jonas, administrator]) {
      expect(await list(other.token)).toEqual([]);
      const refused = await send("DELETE", path, other.token);
      expect({ status: refused.status, body: await refused.json() }).toEqual(unknown);
    }
    const second = await created(anna.token, { name: "Second" });
    // The key of one account under the name of the other, and something that is no ID.
    for (const wrong of [
      `${PATH}/${second.account.id}/keys/${account.key!.id}`,
      `${PATH}/x/keys/${account.key!.id}`,
      `${PATH}/${account.id}/keys/x`,
    ])
      expect((await send("DELETE", wrong, anna.token)).status, wrong).toBe(404);
    expect(await serviceAccountCredentials.authenticateApiToken(token)).not.toBeNull();

    const both = await Promise.all([1, 2].map(async () => (await send("DELETE", path, anna.token)).status));
    expect(both.sort()).toEqual([200, 404]);
    expect(await serviceAccountCredentials.authenticateApiToken(token)).toBeNull();
    expect((await list(anna.token)).find(({ id }) => id === account.id)).toEqual({ ...account, key: null });
    expect((await list(anna.token)).find(({ id }) => id === second.account.id)?.key).not.toBeNull();
  });

  test("an expired key is refused and stays in the list as expired", async () => {
    const anna = await person();
    const { account, token } = await created(anna.token);
    const [row] = await sql<{ expires_at: Date }[]>`UPDATE auth.service_account_credentials SET expires_at = now() - interval '1 hour'
      WHERE id = ${account.key!.id}::uuid RETURNING expires_at`;
    expect(await serviceAccountCredentials.authenticateApiToken(token)).toBeNull();
    const [listed] = await list(anna.token);
    expect(listed).toEqual({ ...account, key: { ...account.key!, state: "expired", expiresAt: row!.expires_at.toISOString() } });
  });
});
