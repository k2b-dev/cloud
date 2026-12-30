import { afterAll, expect, test } from "bun:test";
import { SignJWT } from "jose";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import {
  CreatePersonServiceAccountResponseSchema,
  ListPersonServiceAccountsResponseSchema,
  PersonServiceAccountSchema,
} from "../contracts/shared";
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
  send("POST", PATH, token, { access: "own", name: "Backup", key: {}, ...body }, language);
/** The whole answer: a field that the contract does not name fails here, too. */
const exactly = <T>(schema: { parse: (body: unknown) => T }, body: unknown): T => {
  const answer = schema.parse(body);
  expect(body).toEqual(answer);
  return answer;
};
const created = async (token: string, body?: Record<string, unknown>) => {
  const answer = await create(token, body);
  expect(answer.status).toBe(201);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  return exactly(CreatePersonServiceAccountResponseSchema, await answer.json());
};
const page = async (token: string, query = "") => {
  const answer = await send("GET", `${PATH}${query}`, token);
  expect(answer.status).toBe(200);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  return exactly(ListPersonServiceAccountsResponseSchema, await answer.json());
};
const list = async (token: string) => (await page(token)).items;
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
    const invocation = async (credentialKind: "session" | "mandate") =>
      (
        await signInvocationToken({
          targetAppId: "core",
          callingAppId: "assistant",
          operation: "capability.query:accounts",
          schemaHash: null,
          authority: {
            sub: anna.user.id,
            principal_type: "user",
            access_subject_type: "user",
            access_subject_id: anna.user.id,
            credential_kind: credentialKind,
            scopes: [],
            ...(credentialKind === "mandate" && {
              mandate_id: crypto.randomUUID(),
              mandate_revision: 1,
              workload_type: "ai.task",
              workload_id: "task-1",
            }),
          },
        })
      ).token;
    const [passedOn, background] = [await invocation("session"), await invocation("mandate")];
    const old = await person();
    await sql`UPDATE auth.session_families SET issued_at = now() - interval '11 minutes' WHERE sid = ${old.browserSignIn.sid}::uuid`;

    const before = await written(anna.user.id);
    expect(before).toEqual({ accounts: 2, keys: 2, successes: 2 });
    const inBrowser = "Create API keys and passkeys in the browser.";
    const refusals: [string, string | null, number, string | undefined, string][] = [
      ["a personal key", personal.data.token, 403, "BROWSER_SIGN_IN_REQUIRED", inBrowser],
      ["the key of such an account", own.key.token, 403, "BROWSER_SIGN_IN_REQUIRED", inBrowser],
      ["an OAuth sign-in", oauth, 403, "BROWSER_SIGN_IN_REQUIRED", inBrowser],
      ["the Cloud app on a phone", phone.token, 403, "BROWSER_SIGN_IN_REQUIRED", inBrowser],
      ["a browser that signed in long ago", old.token, 403, "REAUTHENTICATE", "Sign in again to confirm it is you."],
      ["a call that an app passes on", passedOn, 401, undefined, "Authentication required"],
      ["a background mandate", background, 401, undefined, "Authentication required"],
      ["nobody", null, 401, undefined, "Authentication required"],
    ];
    for (const [way, token, status, code, message] of refusals) {
      const answer = await create(token);
      expect({ status: answer.status, body: await answer.json() }, way).toEqual({ status, body: { ...(code ? { code } : {}), message } });
      // A refused caller learns nothing about its input either.
      expect((await create(token, { name: "" })).status, way).toBe(way === "a browser that signed in long ago" ? 400 : status);
    }
    expect(await (await create(old.token, {}, "de")).json()).toMatchObject({ message: "Zur Bestätigung der Identität erneut anmelden." });
    expect(await written(anna.user.id)).toEqual(before);
    expect(await written(old.user.id)).toEqual({ accounts: 0, keys: 0, successes: 0 });
    // The log names a refusal by what was asked for, not as a key with full access.
    expect(await audited(old.user.id, "service_account_credential.create")).toContainEqual({ outcome: "denied", access: "own" });

    const path = `${PATH}/${own.account.id}/keys/${own.key.id}`;
    const useless: [string, string | null, number, string | undefined][] = [
      ["a personal key", personal.data.token, 403, "API_KEY_CANNOT_CHANGE_KEYS"],
      ["the key of the account itself", own.key.token, 403, "API_KEY_CANNOT_CHANGE_KEYS"],
      ["the Cloud app on a phone", phone.token, 403, "FORBIDDEN"],
      ["a call that an app passes on", passedOn, 401, undefined],
      ["a background mandate", background, 401, undefined],
      ["nobody", null, 401, undefined],
    ];
    for (const [way, token, status, code] of useless) {
      const answer = await send("DELETE", path, token);
      expect([answer.status, (await answer.json()).code], way).toEqual([status, code]);
    }
    // No key sees the list either, whether its account has all rights of the person or only its own.
    for (const token of [personal.data.token, own.key.token]) {
      const answer = await send("GET", PATH, token);
      expect({ status: answer.status, body: await answer.json() }).toEqual({
        status: 403,
        body: {
          code: "FORBIDDEN",
          message: "An API key or a service account cannot see or change the service accounts of a person. Sign in as this person.",
        },
      });
    }
    for (const token of [anna.token, oauth, phone.token])
      expect(await list(token)).toMatchObject([{ id: own.account.id, key: { id: own.key.id, state: "active" } }]);
  });

  test("the emergency account gets none", async () => {
    const emergency = await person({ uid: "admin", admin: true });
    const answer = await create(emergency.token);
    expect(answer.status).toBe(403);
    expect(await answer.json()).toEqual({
      code: "SIGN_IN_METHOD_UNAVAILABLE",
      message: "The emergency account cannot create service accounts. Sign in with your own account.",
    });
    expect(await written(emergency.user.id)).toEqual({ accounts: 0, keys: 0, successes: 0 });
  });

  test("account and key come together, without any access, and the log says that the account has rights of its own", async () => {
    const anna = await person();
    const { account, key } = await created(anna.token, { name: "  Backup  ", key: { expiresAt: "2999-01-01T00:00:00.000Z" } });
    // The same words as for an account at an object. The key has no scopes, and the answer does not claim any.
    expect(account).toEqual({
      id: expect.any(String),
      name: "Backup",
      access: "own",
      status: "active",
      key: {
        id: key.id,
        state: "active",
        createdAt: account.createdAt,
        expiresAt: "2999-01-01T00:00:00.000Z",
        lastUsedAt: null,
      },
      createdAt: expect.any(String),
    });
    expect(key).toEqual({ id: expect.any(String), expiresAt: "2999-01-01T00:00:00.000Z", token: expect.stringMatching(/^cld_/) });
    expect(await list(anna.token)).toEqual([account]);
    expect(JSON.stringify(await list(anna.token))).not.toContain(key.token.split("_")[2]!);
    expect(await serviceAccounts.get({ id: account.id })).toMatchObject({
      kind: null,
      access: "own",
      owner: { kind: "person", userId: anna.user.id },
      delegatedUserId: null,
      managedBy: null,
    });
    const [stored] = await sql<{ scopes: string[] | null; grants: number }[]>`SELECT scopes,
      (SELECT count(*)::int FROM auth.access WHERE service_account_id = ${account.id}::uuid) AS grants
      FROM auth.service_account_credentials WHERE id = ${key.id}::uuid`;
    expect(stored).toEqual({ scopes: null, grants: 0 });
    expect(await audited(anna.user.id, "service_account_credential.create")).toEqual([{ outcome: "allowed", access: "own" }]);
    // The page "API keys" and `cld` call every entry of that list a key with full access.
    expect(await (await send("GET", "/api-keys", anna.token)).json()).toEqual({ items: [] });
    expect((await send("DELETE", `/api-keys/${key.id}`, anna.token)).status).toBe(404);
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
      { key: undefined },
      { key: null },
      { key: { expiresAt: "tomorrow" } },
      { key: { scopes: ["read"] } },
      { expiresAt: "2999-01-01T00:00:00.000Z" },
      { scopes: ["read"] },
    ]) {
      expect((await create(anna.token, body)).status, JSON.stringify(body)).toBe(400);
      expect(await written(anna.user.id), JSON.stringify(body)).toEqual(none);
    }
    const past = await create(anna.token, { key: { expiresAt: "2020-01-01T00:00:00.000Z" } });
    expect([past.status, (await past.json()).code]).toEqual([400, "API_KEY_END_IN_PAST"]);
    expect(await written(anna.user.id)).toEqual(none);
    await created(anna.token, { name: "n".repeat(120) });
    const same = await Promise.all([1, 2].map(() => created(anna.token, { name: "Same name" })));
    expect(new Set(same.map(({ account }) => account.id)).size).toBe(2);
    expect(await written(anna.user.id)).toEqual({ accounts: 3, keys: 3, successes: 3 });
    // Oldest first and in pages, as the accounts of an object.
    expect((await list(anna.token)).map((account) => account.name)).toEqual(["n".repeat(120), "Same name", "Same name"]);
    const second = await page(anna.token, "?page=2&per_page=2");
    expect(second.items.map((account) => account.name)).toEqual(["Same name"]);
    expect(second.pagination).toEqual({ page: 2, per_page: 2, total: 3, total_pages: 2, has_next: false });
  });

  test("over the routes, only the person sees the account and ends its key, and the account stays", async () => {
    const [anna, jonas, administrator] = [await person(), await person({ name: "Jonas" }), await person({ admin: true })];
    const {
      account,
      key: { token },
    } = await created(anna.token);
    const path = `${PATH}/${account.id}/keys/${account.key!.id}`;
    const missing = await send("DELETE", `${PATH}/${crypto.randomUUID()}/keys/${crypto.randomUUID()}`, jonas.token);
    const unknown = { status: missing.status, body: await missing.json() };
    expect(unknown.status).toBe(404);
    for (const other of [jonas, administrator]) {
      expect(await page(other.token)).toMatchObject({ items: [], pagination: { total: 0 } });
      const refused = await send("DELETE", path, other.token);
      expect({ status: refused.status, body: await refused.json() }).toEqual(unknown);
    }
    // Not by the time either: while somebody changes the account, a stranger waits for nothing.
    await sql.begin(async (tx) => {
      await tx`SELECT 1 FROM auth.service_accounts sa JOIN auth.service_account_credentials c ON c.service_account_id = sa.id
        WHERE sa.id = ${account.id}::uuid FOR UPDATE`;
      expect((await send("DELETE", path, jonas.token)).status).toBe(404);
    });
    const second = await created(anna.token, { name: "Second" });
    // The key of one account under the name of the other, and something that is no ID.
    for (const [wrong, status] of [
      [`${PATH}/${second.account.id}/keys/${account.key!.id}`, 404],
      [`${PATH}/x/keys/${account.key!.id}`, 400],
      [`${PATH}/${account.id}/keys/x`, 400],
    ] as const)
      expect((await send("DELETE", wrong, anna.token)).status, wrong).toBe(status);
    expect(await serviceAccountCredentials.authenticateApiToken(token)).not.toBeNull();

    const both = await Promise.all([1, 2].map(async () => send("DELETE", path, anna.token)));
    expect(both.map(({ status }) => status).sort()).toEqual([200, 404]);
    const ended = both.find(({ status }) => status === 200)!;
    expect(ended.headers.get("cache-control")).toBe("no-store");
    const left = exactly(PersonServiceAccountSchema, await ended.json());
    expect(left).toEqual({ ...account, key: null });
    expect(await serviceAccountCredentials.authenticateApiToken(token)).toBeNull();
    expect((await list(anna.token)).find(({ id }) => id === account.id)).toEqual(left);
    expect((await list(anna.token)).find(({ id }) => id === second.account.id)?.key).not.toBeNull();
  });

  test("an expired key is refused and stays in the list as expired", async () => {
    const anna = await person();
    const {
      account,
      key: { token },
    } = await created(anna.token);
    const [row] = await sql<{ expires_at: Date }[]>`UPDATE auth.service_account_credentials SET expires_at = now() - interval '1 hour'
      WHERE id = ${account.key!.id}::uuid RETURNING expires_at`;
    expect(await serviceAccountCredentials.authenticateApiToken(token)).toBeNull();
    const [listed] = await list(anna.token);
    expect(listed).toEqual({ ...account, key: { ...account.key!, state: "expired", expiresAt: row!.expires_at.toISOString() } });
  });
});
