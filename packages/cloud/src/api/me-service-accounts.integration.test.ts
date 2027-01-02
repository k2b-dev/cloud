import { afterAll, beforeAll, expect, test } from "bun:test";
import { SignJWT } from "jose";
import { meterSql } from "../../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../scripts/fixtures/test-infra";
import accountCommands from "../cli/account";
import type { CloudCliContext } from "../cli/index";
import {
  ChangedPersonServiceAccountKeySchema,
  CreatePersonServiceAccountResponseSchema,
  ListPersonServiceAccountsResponseSchema,
  PersonServiceAccountSchema,
} from "../contracts/person-service-accounts";
import { AvatarStateSchema } from "../contracts/profile";
import { AccountActivityListResponseSchema, AI_INFERENCE_SCOPE } from "../contracts/shared";
import { sql } from "../runtime/clients";
import { createAccess } from "../server/services/access";
import { accounts } from "../services/accounts";
import { signInvocationToken } from "../services/identity/invocation-token";
import { prepareIdentitySigner } from "../services/identity/key-ring";
import { getIdentityRuntimeConfig } from "../services/identity/runtime-config";
import { makeModelsOnlyKey } from "../services/models-only-key.test-fixture";
import { serviceAccountCredentials } from "../services/service-account-credentials";
import { serviceAccounts } from "../services/service-accounts";
import { session } from "../services/session";
import { createTestAppSession, createTestSession } from "../services/session/session.test-fixture";
import * as settings from "../services/settings";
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
let emergency: ReturnType<typeof person> | undefined;
/** The one account of this name. */
const emergencyAccount = () => {
  emergency ??= person({ uid: "admin", admin: true });
  return emergency;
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
const made = async (token: string, body?: Record<string, unknown>) => {
  const answer = await create(token, body);
  expect(answer.status).toBe(201);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  return exactly(CreatePersonServiceAccountResponseSchema, await answer.json());
};
const created = async (token: string, body?: Record<string, unknown>) => {
  const { account, key } = await made(token, body);
  if (!key) throw new Error("The new account has no key");
  return { account, key };
};
const signsIn = async (token: string) => (await serviceAccountCredentials.authenticateApiToken(token)) !== null;
const expireKey = (id: string) =>
  sql`UPDATE auth.service_account_credentials SET expires_at = now() - interval '1 hour' WHERE id = ${id}::uuid`;
/** What decides whether an account works, as the tables hold it. */
const stored = async (id: string) => {
  const [row] = await sql<{ name: string; status: string; access: string; valid: number; grants: number }[]>`
    SELECT sa.name, sa.status, sa.account_access AS access,
      (SELECT count(*)::int FROM auth.service_account_credentials c WHERE c.service_account_id = sa.id AND c.status = 'active'
        AND (c.expires_at IS NULL OR c.expires_at > now())) AS valid,
      (SELECT count(*)::int FROM auth.access grant_ WHERE grant_.service_account_id = sa.id) AS grants
    FROM auth.service_accounts sa WHERE sa.id = ${id}::uuid`;
  return row ?? null;
};
/** The person manages an object, and adds the account there. One with all rights of the person can only have an entry from before. */
const grant = async (serviceAccountId: string, userId: string) => {
  const [before] = await sql`INSERT INTO auth.access (service_account_id, permission)
    SELECT id, 'read' FROM auth.service_accounts WHERE id = ${serviceAccountId}::uuid AND account_access = 'owner' RETURNING id`;
  if (before) return;
  const manages = await createAccess({ principal: { type: "user", userId }, permission: "admin" });
  if (!manages.ok) throw new Error(manages.error.message);
  const added = await createAccess({
    principal: { type: "service_account", serviceAccountId },
    permission: "read",
    resourceAccess: { own: [manages.data.id], inherited: null },
    requestedBy: { type: "user", userId },
  });
  if (!added.ok) throw new Error(added.error.message);
};
const PHOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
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
  // A test asks far more in one second than a person does.
  beforeAll(() => settings.set("security.rate_limit_per_second", 100_000));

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
    // Each creation claims an account and a key.
    expect(before).toEqual({ accounts: 2, keys: 2, successes: 4 });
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
      expect(await list(token)).toMatchObject([
        { id: own.account.id, access: "own", key: { id: own.key.id, state: "active" } },
        { access: "owner", key: { id: personal.data.credential.id, state: "active" } },
      ]);
  });

  test("the emergency account gets none", async () => {
    const emergency = await emergencyAccount();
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
      avatarHash: null,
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
    const [row] = await sql<{ scopes: string[] | null; grants: number }[]>`SELECT scopes,
      (SELECT count(*)::int FROM auth.access WHERE service_account_id = ${account.id}::uuid) AS grants
      FROM auth.service_account_credentials WHERE id = ${key.id}::uuid`;
    expect(row).toEqual({ scopes: null, grants: 0 });
    expect(await audited(anna.user.id, "service_account_credential.create")).toEqual([{ outcome: "allowed", access: "own" }]);
    expect(await list(anna.token)).toEqual([account]);
  });

  test("a wrong request writes nothing, and names may repeat", async () => {
    const anna = await person();
    const none = { accounts: 0, keys: 0, successes: 0 };
    for (const body of [
      { access: "everything" },
      { access: undefined },
      { name: "" },
      { name: "   " },
      { name: "n".repeat(121) },
      { key: { expiresAt: "tomorrow" } },
      { picture: { use: "photo" } },
      { picture: { dataUrl: "data:image/svg+xml;base64,PHN2Zz4=" } },
      { key: { scopes: ["read"] } },
      { expiresAt: "2999-01-01T00:00:00.000Z" },
      { scopes: ["read"] },
    ]) {
      // A picture that cannot be shown leaves no account behind either.
      expect((await create(anna.token, body)).status, JSON.stringify(body)).toBe(body.picture?.use ? 409 : 400);
      expect(await written(anna.user.id), JSON.stringify(body)).toEqual(none);
    }
    const past = await create(anna.token, { key: { expiresAt: "2020-01-01T00:00:00.000Z" } });
    expect([past.status, (await past.json()).code]).toEqual([400, "API_KEY_END_IN_PAST"]);
    expect(await written(anna.user.id)).toEqual(none);
    await created(anna.token, { name: "n".repeat(120) });
    const same = await Promise.all([1, 2].map(() => created(anna.token, { name: "Same name" })));
    expect(new Set(same.map(({ account }) => account.id)).size).toBe(2);
    expect(await written(anna.user.id)).toEqual({ accounts: 3, keys: 3, successes: 6 });
    // Oldest first and in pages, as the accounts of an object.
    expect((await list(anna.token)).map((account) => account.name)).toEqual(["n".repeat(120), "Same name", "Same name"]);
    const second = await page(anna.token, "?page=2&per_page=2");
    expect(second.items.map((account) => account.name)).toEqual(["Same name"]);
    expect(second.pagination).toEqual({ page: 2, per_page: 2, total: 3, total_pages: 2, has_next: false });
  });

  test("only the person sees the account and ends its key, and the account stays", async () => {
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
    // An account from before can have an expired key beside its valid one. Removing the valid one does not bring it back.
    const [valid] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_account_credentials (service_account_id, name, token_prefix, secret_hash, scopes)
      VALUES (${account.id}::uuid, 'Later', ${crypto.randomUUID().slice(0, 12)}, ${`unscoped:sha256:${"0".repeat(64)}`}, NULL) RETURNING id`;
    expect((await list(anna.token))[0]?.key).toMatchObject({ id: valid!.id, state: "active" });
    const removed = await send("DELETE", `${PATH}/${account.id}/keys/${valid!.id}`, anna.token);
    expect([removed.status, await removed.json()]).toEqual([200, { ...account, key: null }]);
  });

  test("an account comes with either access, with and without a key, and with a picture, in one step", async () => {
    const anna = await person();
    for (const access of ["own", "owner"] as const) {
      const full = await created(anna.token, { access, name: `${access} with a key`, picture: { dataUrl: PHOTO } });
      expect(full.account).toMatchObject({ access, status: "active", avatarHash: expect.any(String), key: { id: full.key.id } });
      const signedIn = await serviceAccountCredentials.authenticateApiToken(full.key.token);
      expect(signedIn?.delegatedUser?.id ?? null).toBe(access === "owner" ? anna.user.id : null);
      const without = await made(anna.token, { access, name: `${access} without a key`, key: undefined });
      expect(without).toEqual({
        account: {
          id: without.account.id,
          name: `${access} without a key`,
          avatarHash: null,
          access,
          status: "active",
          key: null,
          createdAt: expect.any(String),
        },
        key: null,
      });
      expect((await made(anna.token, { access, name: "No key", key: null })).key).toBeNull();
      expect(await stored(without.account.id)).toMatchObject({ access, status: "active", valid: 0 });
    }
    expect((await list(anna.token)).map(({ name }) => name)).toEqual([
      "own with a key",
      "own without a key",
      "No key",
      "owner with a key",
      "owner without a key",
      "No key",
    ]);
    expect(await audited(anna.user.id, "service_account.create")).toEqual(
      ["own", "own", "own", "owner", "owner", "owner"].map((access) => ({ outcome: "allowed", access })),
    );
  });

  test("the activity of the person says that an account was created, with a key and without one, and claims nothing refused", async () => {
    const anna = await person();
    const activity = async () => {
      const answer = await send("GET", "/activity", anna.token);
      expect(answer.status).toBe(200);
      const { items } = AccountActivityListResponseSchema.parse(await answer.json());
      return items.map(({ label, outcome, context }) => [label, outcome, context]);
    };
    const past = { expiresAt: "2020-01-01T00:00:00.000Z" };
    expect((await create(anna.token, { name: "Refused", key: past })).status).toBe(400);
    const refused = await activity();
    expect(refused.filter(([, outcome]) => outcome === "allowed")).toEqual([]);

    const answer = await me.request(PATH, {
      method: "POST",
      headers: { authorization: `Bearer ${anna.token}`, "content-type": "application/json", "x-request-id": "one-step" },
      body: JSON.stringify({ access: "own", name: "Backup", key: {}, picture: { dataUrl: PHOTO } }),
    });
    const full = CreatePersonServiceAccountResponseSchema.parse(await answer.json());
    const without = await made(anna.token, { access: "owner", name: "Later", key: null });
    // Newest first, and the key after the account that it belongs to.
    expect(await activity()).toEqual([
      ["Service account created", "allowed", "Later"],
      ["API key created", "allowed", "Backup"],
      ["Service account created", "allowed", "Backup"],
      ...refused,
    ]);
    const entries = await sql<{ target_id: string; request_id: string | null; metadata: unknown }[]>`
      SELECT target_id, request_id, metadata FROM audit.events
      WHERE actor_user_id = ${anna.user.id}::uuid AND action LIKE 'service_account%create' AND outcome = 'allowed' ORDER BY id`;
    expect(entries.map(({ target_id }) => target_id)).toEqual([full.account.id, full.key!.id, without.account.id]);
    expect(entries.map(({ request_id }) => request_id)).toEqual(["one-step", "one-step", null]);
    // As much as after an account without a key.
    expect([entries[0]!.metadata, entries[2]!.metadata]).toEqual([{ access: "own" }, { access: "owner" }]);
  });

  test("nobody creates anything without a confirmed browser sign-in, also no account without a key", async () => {
    const [anna, old, emergency] = [await person(), await person(), await emergencyAccount()];
    const key = await created(anna.token, { access: "owner" });
    const { account } = await made(old.token, { key: null });
    const { account: replaceable } = await created(old.token);
    const phone = await createTestAppSession(anna.user.id);
    await sql`UPDATE auth.session_families SET issued_at = now() - interval '11 minutes' WHERE sid = ${old.browserSignIn.sid}::uuid`;
    const before = await written(old.user.id);
    const refusals: [string, string, string][] = [
      ["a key", key.key.token, "BROWSER_SIGN_IN_REQUIRED"],
      ["the phone", phone.token, "BROWSER_SIGN_IN_REQUIRED"],
      ["an old sign-in", old.token, "REAUTHENTICATE"],
    ];
    for (const [way, token, code] of refusals) {
      for (const access of ["own", "owner"]) {
        const answer = await create(token, { access, key: null });
        expect([answer.status, (await answer.json()).code], way).toEqual([403, code]);
      }
      for (const [path, body] of [
        [`${PATH}/${account.id}/keys`, {}],
        [`${PATH}/${replaceable.id}/keys/${replaceable.key!.id}/replace`, {}],
      ] as const) {
        const answer = await send("POST", path, token, body);
        expect([answer.status, (await answer.json()).code], `${way} ${path}`).toEqual([403, code]);
      }
    }
    expect(await written(old.user.id)).toEqual(before);
    expect(await stored(replaceable.id)).toMatchObject({ valid: 1 });
    // The phone ends nothing either: whoever holds it must not take away what other programs use.
    for (const path of [`${PATH}/${key.account.id}`, `${PATH}/${key.account.id}/keys/${key.key.id}`])
      expect((await send("DELETE", path, phone.token)).status, path).toBe(403);
    expect(await signsIn(key.key.token)).toBe(true);

    for (const access of ["own", "owner"])
      for (const body of [{ access }, { access, key: null }]) {
        const answer = await create(emergency.token, body);
        expect([answer.status, (await answer.json()).code]).toEqual([403, "SIGN_IN_METHOD_UNAVAILABLE"]);
      }
    expect(await written(emergency.user.id)).toEqual({ accounts: 0, keys: 0, successes: 0 });
  });

  test("the emergency account gives no key to an account that it has", async () => {
    const emergency = await emergencyAccount();
    const kept = await serviceAccounts.createOwnOfPerson({ name: "From before", userId: emergency.user.id });
    if (!kept.ok) throw new Error(kept.error.message);
    const answer = await send("POST", `${PATH}/${kept.data.id}/keys`, emergency.token, {});
    expect(await answer.json()).toEqual({
      code: "SIGN_IN_METHOD_UNAVAILABLE",
      message: "The emergency account cannot create service accounts. Sign in with your own account.",
    });
    expect(await stored(kept.data.id)).toMatchObject({ valid: 0 });
  });

  test("the person changes name and picture, and nothing else of the account changes", async () => {
    const anna = await person();
    for (const access of ["own", "owner"]) {
      const { account, key } = await created(anna.token, { access });
      await grant(account.id, anna.user.id);
      const path = `${PATH}/${account.id}`;
      const renamed = await send("PATCH", path, anna.token, { name: "  Night backup " });
      expect(renamed.status).toBe(200);
      expect(exactly(PersonServiceAccountSchema, await renamed.json())).toEqual({ ...account, name: "Night backup" });
      expect((await serviceAccountCredentials.getOverview({ id: key.id }))?.name).toBe("Night backup");
      for (const body of [
        {},
        { name: "" },
        { name: "x".repeat(121) },
        { access: "owner" },
        { name: "A", access: "owner" },
        { name: "A", status: "active" },
      ])
        expect((await send("PATCH", path, anna.token, body)).status, JSON.stringify(body)).toBe(400);

      const photo = await send("PUT", `${path}/avatar`, anna.token, { dataUrl: PHOTO });
      expect(photo.status).toBe(200);
      const shown = exactly(AvatarStateSchema, await photo.json());
      expect(shown).toMatchObject({ kind: "photo", hasPhoto: true });
      expect(await (await send("GET", `${path}/avatar`, anna.token)).json()).toEqual(shown);
      expect((await list(anna.token)).find(({ id }) => id === account.id)?.avatarHash).toBe(shown.avatarHash);
      expect(await (await send("DELETE", `${path}/avatar`, anna.token)).json()).toMatchObject({ kind: "built", hasPhoto: false });
      expect((await send("PUT", `${path}/avatar`, anna.token, { use: "photo" })).status).toBe(409);
      expect(await stored(account.id)).toEqual({ name: "Night backup", status: "active", access, valid: 1, grants: 1 });
      expect(await signsIn(key.token)).toBe(true);
    }
  });

  test("a key is replaced, removed and created again, and every grant stays", async () => {
    const anna = await person();
    for (const access of ["own", "owner"]) {
      const first = await created(anna.token, { access, key: { expiresAt: "2999-01-01T00:00:00.000Z" } });
      const path = `${PATH}/${first.account.id}/keys`;
      await grant(first.account.id, anna.user.id);
      const busy = await send("POST", path, anna.token, {});
      expect([busy.status, await busy.json()]).toEqual([
        409,
        { code: "CONFLICT", message: "This service account already has a valid API key. Replace that key instead." },
      ]);

      const answer = await send("POST", `${path}/${first.key.id}/replace`, anna.token, {});
      expect(answer.status).toBe(201);
      expect(answer.headers.get("cache-control")).toBe("no-store");
      const second = exactly(ChangedPersonServiceAccountKeySchema, await answer.json());
      expect(second.account).toEqual({
        ...first.account,
        key: { ...first.account.key!, id: second.key.id, createdAt: expect.any(String) },
      });
      expect([await signsIn(first.key.token), await signsIn(second.key.token)]).toEqual([false, true]);
      const again = await send("POST", `${path}/${first.key.id}/replace`, anna.token, {});
      expect([again.status, (await again.json()).message]).toEqual([
        409,
        "This API key was already replaced or removed. Load the list again.",
      ]);
      const past = await send("POST", `${path}/${second.key.id}/replace`, anna.token, { expiresAt: "2020-01-01T00:00:00.000Z" });
      expect([past.status, (await past.json()).code]).toEqual([400, "API_KEY_END_IN_PAST"]);
      // The refusal ended nothing.
      expect(await signsIn(second.key.token)).toBe(true);
      const endless = ChangedPersonServiceAccountKeySchema.parse(
        await (await send("POST", `${path}/${second.key.id}/replace`, anna.token, { expiresAt: null })).json(),
      );
      expect(endless.key.expiresAt).toBeNull();

      const removed = await send("DELETE", `${path}/${endless.key.id}`, anna.token);
      expect([removed.status, await removed.json()]).toEqual([200, { ...first.account, key: null }]);
      expect(await signsIn(endless.key.token)).toBe(false);
      expect(await stored(first.account.id)).toMatchObject({ status: "active", access, valid: 0, grants: 1 });
      expect((await send("DELETE", `${path}/${endless.key.id}`, anna.token)).status).toBe(404);
      expect((await send("POST", `${path}/${endless.key.id}/replace`, anna.token, {})).status).toBe(409);

      const later = await send("POST", path, anna.token, {});
      expect(later.status).toBe(201);
      const third = exactly(ChangedPersonServiceAccountKeySchema, await later.json());
      expect(await list(anna.token)).toContainEqual(third.account);
      expect(await signsIn(third.key.token)).toBe(true);
      expect(await stored(first.account.id)).toMatchObject({ valid: 1, grants: 1 });

      // A key that has expired leaves room for a new one, and none of the two comes back.
      await expireKey(third.key.id);
      const fourth = ChangedPersonServiceAccountKeySchema.parse(await (await send("POST", path, anna.token, {})).json());
      expect((await send("DELETE", `${path}/${fourth.key.id}`, anna.token)).status).toBe(200);
      expect((await list(anna.token)).find(({ id }) => id === first.account.id)?.key).toBeNull();
    }
  });

  test("after a key only for AI models the next one is like every other, replaced or created", async () => {
    const anna = await person();
    const scopesOf = async (id: string) => (await serviceAccountCredentials.getOverview({ id }))?.scopes;
    /** The account of such a key, which the changeover disabled and an administrator enabled again. */
    const enabledAgain = async (name: string) => {
      const models = await serviceAccountCredentials.createUserApiToken({ ...anna, name });
      if (!models.ok) throw new Error(models.error.message);
      const { id, serviceAccountId } = (await makeModelsOnlyKey(models.data)).credential;
      expect(await scopesOf(id)).toEqual([AI_INFERENCE_SCOPE]);
      await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${serviceAccountId}::uuid`;
      await sql`INSERT INTO auth.changeover_disabled_accounts (service_account_id) VALUES (${serviceAccountId}::uuid)`;
      expect((await list(anna.token)).some((account) => account.id === serviceAccountId)).toBe(false);
      expect((await serviceAccounts.setStatus({ id: serviceAccountId, status: "active" })).ok).toBe(true);
      return { serviceAccountId, keyId: id, keys: `${PATH}/${serviceAccountId}/keys` };
    };
    const next = async (path: string) => {
      const answer = await send("POST", path, anna.token, {});
      expect(answer.status).toBe(201);
      return ChangedPersonServiceAccountKeySchema.parse(await answer.json());
    };

    const [first, second] = [await enabledAgain("Replaced"), await enabledAgain("Created again")];
    const replaced = await next(`${first.keys}/${first.keyId}/replace`);
    expect((await send("DELETE", `${second.keys}/${second.keyId}`, anna.token)).status).toBe(200);
    const created = await next(second.keys);
    for (const [{ serviceAccountId }, { account, key }] of [
      [first, replaced],
      [second, created],
    ] as const) {
      expect(account).toMatchObject({ id: serviceAccountId, access: "owner", status: "active" });
      expect(await scopesOf(key.id)).toBeNull();
      expect(await stored(serviceAccountId)).toMatchObject({ valid: 1, access: "owner" });
      expect((await send("GET", "/", key.token)).status).toBe(200);
    }
  });

  test("the routes of the page before answer an older cld with the address of the new page", async () => {
    const anna = await person();
    const before = await settings.get<string>("app.url");
    await settings.set("app.url", "https://cloud.example.test");
    try {
      for (const [method, path, body] of [
        ["GET", "/api-keys", undefined],
        ["POST", "/api-keys", { name: "Desktop", access: "full" }],
        ["DELETE", `/api-keys/${crypto.randomUUID()}`, undefined],
      ] as const)
        for (const [language, words] of [
          ["en", "Look after your keys on this page: https://cloud.example.test/me/service-accounts "],
          ["de", "kümmerst du dich auf dieser Seite: https://cloud.example.test/me/service-accounts "],
        ] as const) {
          const answer = await send(method, path, anna.token, body, language);
          const { code, message } = await answer.json();
          expect([answer.status, code], `${method} ${path}`).toEqual([410, "API_KEYS_MOVED"]);
          expect(message).toContain(words);
        }
      expect((await send("GET", "/api-keys", null)).status).toBe(401);
    } finally {
      await settings.set("app.url", before);
    }
  });

  test("the list has the accounts with rights of their own first, each group oldest first, also across pages", async () => {
    const anna = await person();
    for (const [access, name] of [
      ["owner", "Report"],
      ["own", "Form"],
      ["owner", "Desktop"],
      ["own", "Backup"],
    ])
      await made(anna.token, { access, name, key: null });
    expect((await list(anna.token)).map(({ name }) => name)).toEqual(["Form", "Backup", "Report", "Desktop"]);
    const pages = [await page(anna.token, "?page=1&per_page=3"), await page(anna.token, "?page=2&per_page=3")];
    expect(pages.flatMap(({ items }) => items.map(({ name }) => name))).toEqual(["Form", "Backup", "Report", "Desktop"]);
  });

  test("a deleted account is gone with its key and its access, and only its name stays", async () => {
    const anna = await person();
    for (const access of ["own", "owner"])
      for (const withKey of [true, false]) {
        const { account, key } = await made(anna.token, { access, name: `${access} ${withKey}`, key: withKey ? {} : null });
        await grant(account.id, anna.user.id);
        const answer = await send("DELETE", `${PATH}/${account.id}`, anna.token);
        expect([answer.status, await answer.json()]).toEqual([200, { deleted: true }]);
        if (key) expect(await signsIn(key.token)).toBe(false);
        expect(await stored(account.id)).toBeNull();
        const [left] = await sql<{ keys: number; grants: number; name: string }[]>`
          SELECT (SELECT count(*)::int FROM auth.service_account_credentials WHERE service_account_id = ${account.id}::uuid) AS keys,
            (SELECT count(*)::int FROM auth.access WHERE service_account_id = ${account.id}::uuid) AS grants,
            (SELECT name FROM auth.deleted_service_accounts WHERE id = ${account.id}::uuid) AS name`;
        expect(left).toEqual({ keys: 0, grants: 0, name: account.name });
        expect((await send("DELETE", `${PATH}/${account.id}`, anna.token)).status).toBe(404);
        const [entry] = await sql<{ target_label: string }[]>`SELECT target_label FROM audit.events
          WHERE action = 'service_account.delete' AND outcome = 'allowed' AND target_id = ${account.id}`;
        expect(entry?.target_label).toBe(account.name);
      }
    expect(await list(anna.token)).toEqual([]);
  });

  test("nobody else reaches an account: not another person, an administrator, a key of the person or its own key", async () => {
    const [anna, ben, administrator] = [await person(), await person({ name: "Ben" }), await person({ admin: true })];
    const annas = await created(anna.token, { access: "owner", name: "Annas key" });
    for (const access of ["own", "owner"]) {
      const { account, key } = await created(anna.token, { access, name: "Secret name" });
      const before = await stored(account.id);
      const steps = (id: string, keyId: string): [string, string, unknown][] => [
        ["PATCH", `/${id}`, { name: "Taken" }],
        ["GET", `/${id}/avatar`, undefined],
        ["PUT", `/${id}/avatar`, { dataUrl: PHOTO }],
        ["DELETE", `/${id}/avatar`, undefined],
        ["POST", `/${id}/keys`, {}],
        ["POST", `/${id}/keys/${keyId}/replace`, {}],
        ["DELETE", `/${id}/keys/${keyId}`, undefined],
        ["DELETE", `/${id}`, undefined],
      ];
      const asks = async (token: string, [method, path, body]: [string, string, unknown]) => {
        const answer = await send(method, `${PATH}${path}`, token, body);
        return { status: answer.status, body: await answer.json() };
      };
      const [real, invented] = [steps(account.id, key.id), steps(crypto.randomUUID(), crypto.randomUUID())];
      for (const [index, step] of real.entries()) {
        const missing = await asks(ben.token, invented[index]!);
        expect(missing, step.join(" ")).toEqual({
          status: 404,
          body: { code: "NOT_FOUND", message: "You have no such service account. Check the ID in the list of your service accounts." },
        });
        for (const other of [ben, administrator]) expect(await asks(other.token, step), step.join(" ")).toEqual(missing);
        // A key learns neither what exists nor what it could do.
        for (const token of [annas.key.token, key.token]) {
          const refused = await asks(token, step);
          expect(refused.status, step.join(" ")).toBe(403);
          expect(refused, step.join(" ")).toEqual(await asks(token, invented[index]!));
          expect(JSON.stringify(refused)).not.toContain("Secret name");
        }
      }
      expect(await stored(account.id)).toEqual(before);
      expect(await signsIn(key.token)).toBe(true);
    }
    for (const other of [ben, administrator]) expect(await list(other.token)).toEqual([]);
  });

  test("what an administrator disabled stays disabled, whatever the person does, and can be deleted", async () => {
    const anna = await person();
    for (const access of ["own", "owner"]) {
      const { account, key } = await created(anna.token, { access });
      const path = `${PATH}/${account.id}`;
      const disabled = await serviceAccounts.setStatus({ id: account.id, status: "disabled" });
      expect(disabled.ok).toBe(true);
      const listed = async () => (await list(anna.token)).find(({ id }) => id === account.id);
      expect(await listed()).toEqual({ ...account, status: "disabled", key: { ...account.key!, state: "account_disabled" } });
      const says = async (method: string, at: string, language: string) => {
        const answer = await send(method, at, anna.token, {}, language);
        return [answer.status, await answer.json()];
      };
      const blocked = (message: string) => [400, { code: "SERVICE_ACCOUNT_NOT_ACTIVE", message }];
      const english =
        "An administrator disabled this service account, so it cannot get an API key. Ask an administrator to enable it, or delete it.";
      expect(await says("POST", `${path}/keys/${key.id}/replace`, "en")).toEqual(blocked(english));
      expect(await says("POST", `${path}/keys`, "de")).toEqual(
        blocked(
          "Ein Administrator hat dieses Dienstkonto deaktiviert, deshalb bekommt es keinen API-Schlüssel. Bitte einen Administrator, es zu aktivieren, oder lösche es.",
        ),
      );
      expect(await (await send("PATCH", path, anna.token, { name: "Renamed" })).json()).toMatchObject({ status: "disabled" });
      expect((await send("PUT", `${path}/avatar`, anna.token, { dataUrl: PHOTO })).status).toBe(200);
      expect(await (await send("DELETE", `${path}/keys/${key.id}`, anna.token)).json()).toMatchObject({ status: "disabled", key: null });
      expect(await says("POST", `${path}/keys`, "en")).toEqual(blocked(english));
      expect(await stored(account.id)).toMatchObject({ status: "disabled", valid: 0 });
      expect((await listed())?.status).toBe("disabled");
      expect((await send("DELETE", path, anna.token)).status).toBe(200);
      expect(await stored(account.id)).toBeNull();
    }
  });

  test("the list leaves out what nobody made by hand and what the changeover disabled", async () => {
    const anna = await person();
    const { account } = await created(anna.token, { access: "owner", name: "By hand" });
    const add = async (name: string, app: string | null, status: string) => {
      const [row] = await sql<{ id: string }[]>`
        INSERT INTO auth.service_accounts (name, kind, delegated_user_id, owned_by_user_id, account_access, managed_by_app, status)
        VALUES (${name}, 'user_delegated', ${anna.user.id}::uuid, ${anna.user.id}::uuid, 'owner', ${app}, ${status})
        RETURNING id`;
      return row!.id;
    };
    // The database has no account of a person that an app looks after, so none can appear.
    await expect(add("Kept by an app", "assistant", "active")).rejects.toThrow("service_accounts_facts_check");
    const old = await add("Old key", null, "disabled");
    await sql`INSERT INTO auth.changeover_disabled_accounts (service_account_id) VALUES (${old}::uuid)`;
    expect(await page(anna.token)).toMatchObject({ items: [{ id: account.id }], pagination: { total: 1 } });
    // It is not there for any other step either.
    for (const [method, path, body] of [
      ["PATCH", "", { name: "Mine" }],
      ["POST", "/keys", {}],
      ["DELETE", "", undefined],
    ] as const)
      expect((await send(method, `${PATH}/${old}${path}`, anna.token, body)).status, `${method} ${path}`).toBe(404);
    expect(await stored(old)).toMatchObject({ name: "Old key" });
    // An administrator brought it back. If one disables it again later, the person sees that as well.
    for (const status of ["active", "disabled"] as const) {
      expect((await serviceAccounts.setStatus({ id: old, status })).ok).toBe(true);
      expect((await list(anna.token)).find(({ id }) => id === old)).toMatchObject({ name: "Old key", status, key: null });
    }
  });

  test("of two requests at the same moment one wins, and never are two keys valid", async () => {
    const anna = await person();
    const statuses = async (...requests: (Response | Promise<Response>)[]) =>
      (await Promise.all(requests)).map(({ status }) => status).sort();
    for (const access of ["own", "owner"])
      for (let round = 0; round < 5; round++) {
        const { account, key } = await created(anna.token, { access });
        const path = `${PATH}/${account.id}`;
        const replace = (id: string, at = path) => send("POST", `${at}/keys/${id}/replace`, anna.token, {});
        expect(await statuses(replace(key.id), replace(key.id))).toEqual([201, 409]);
        expect(await stored(account.id)).toMatchObject({ valid: 1 });

        const [now] = (await list(anna.token)).filter(({ id }) => id === account.id);
        expect((await send("DELETE", `${path}/keys/${now!.key!.id}`, anna.token)).status).toBe(200);
        // The same account in capitals is the same account.
        const add = (at: string) => send("POST", `${at}/keys`, anna.token, {});
        expect(await statuses(add(path), add(`${PATH}/${account.id.toUpperCase()}`))).toEqual([201, 409]);
        expect(await stored(account.id)).toMatchObject({ valid: 1 });

        const [last] = (await list(anna.token)).filter(({ id }) => id === account.id);
        const [replaced, deleted] = await Promise.all([replace(last!.key!.id), send("DELETE", path, anna.token)]);
        // One of the two can also find the other at work. Then it says so, and the person tries again.
        expect([201, 404, 409]).toContain(replaced.status);
        expect([200, 409]).toContain(deleted.status);
        if (deleted.status === 409) expect((await send("DELETE", path, anna.token)).status).toBe(200);
        expect(await stored(account.id)).toBeNull();
        if (replaced.status === 201) expect(await signsIn((await replaced.json()).key.token)).toBe(false);
      }
  });

  test("people who delete their accounts at the same moment do not get in each other's way", async () => {
    const people = await Promise.all([person(), person({ name: "Jonas Beispiel" }), person({ name: "Mia Muster" })]);
    for (let round = 0; round < 5; round++) {
      const accounts: { token: string; path: string }[] = [];
      for (const { token } of people)
        for (const name of ["First", "Second"]) accounts.push({ token, path: `${PATH}/${(await created(token, { name })).account.id}` });
      const answers = await Promise.all(accounts.map(async ({ token, path }) => send("DELETE", path, token)));
      expect(answers.map(({ status }) => status)).toEqual(accounts.map(() => 200));
    }
  });

  test("cld lists the accounts, removes a key and deletes an account over these routes", async () => {
    const anna = await person();
    const { account, key } = await created(anna.token, { access: "owner", name: "Night backup" });
    const cld = async (token: string, args: string[], yes = false) => {
      const lines: string[] = [];
      const print = (value: unknown = "") => void lines.push(typeof value === "string" ? value : JSON.stringify(value));
      const ctx: CloudCliContext = {
        args: ["service-accounts", ...args],
        flags: yes ? { yes } : {},
        options: { profile: "test", server: "https://cloud.example.test", token, output: "text", locale: "en" },
        getDefault: async () => undefined,
        setDefault: async () => undefined,
        createApiClient: () => {
          throw new Error("unused");
        },
        fetch: async (path, init) => send(init?.method ?? "GET", String(path).replace("/api/me", ""), token),
        readJson: async (response) => response.json(),
        print,
        write: async (value) => print(value),
        error: print,
        json: print,
        jsonLine: print,
        table: (rows, columns) => {
          for (const row of rows) print(columns.map(({ key, value }) => (value ? value(row) : row[String(key)])).join(" | "));
        },
      };
      await Promise.resolve(accountCommands.run(ctx)).catch((error: unknown) => print(error instanceof Error ? error.message : error));
      return lines;
    };
    expect((await cld(anna.token, ["list"]))[0]).toBe(
      `Night backup | everything you may do | never | Active | ${(await list(anna.token))[0]!.key!.lastUsedAt ?? "—"} | Active | ${account.id}`,
    );
    expect((await cld(key.token, ["list"]))[0]).toStartWith("Only you can see and change your service accounts.");
    expect((await serviceAccounts.setStatus({ id: account.id, status: "disabled" })).ok).toBe(true);
    expect((await cld(anna.token, ["list"])).join("\n")).toContain("an administrator disabled this account");
    expect((await serviceAccounts.setStatus({ id: account.id, status: "active" })).ok).toBe(true);
    expect(await cld(anna.token, ["remove-key", account.id], true)).toEqual([
      'API key of "Night backup" removed. The service account keeps its access.',
      "Nobody can sign in with this account until it gets a new key. Create one on this page: https://cloud.example.test/me/service-accounts",
    ]);
    expect(await signsIn(key.token)).toBe(false);
    expect(await stored(account.id)).toMatchObject({ status: "active", valid: 0 });
    expect(await cld(anna.token, ["delete", account.id], true)).toEqual(['Service account "Night backup" deleted.']);
    expect(await stored(account.id)).toBeNull();
  });

  test("a list of 200 accounts costs as many statements as a list with one", async () => {
    const anna = await person();
    const fill = (count: number) => sql`
      WITH added AS (
        INSERT INTO auth.service_accounts (name, kind, owned_by_user_id, account_access)
        SELECT 'Account ' || n, NULL, ${anna.user.id}::uuid, 'own' FROM generate_series(1, ${count}::int) n RETURNING id, name
      )
      INSERT INTO auth.service_account_credentials (service_account_id, name, token_prefix, secret_hash, scopes)
      SELECT id, name, substr(md5(id::text), 1, 12), 'unscoped:sha256:' || repeat('0', 64), NULL FROM added`;
    await fill(1);
    // The first request also loads what the process keeps.
    await page(anna.token, "?per_page=100");
    const meter = await meterSql();
    try {
      const [own, all]: [number[], number[]] = [[], []];
      for (const [more, total] of [
        [0, 1],
        [19, 20],
        [180, 200],
      ] as const) {
        if (more) await fill(more);
        const statements = await meter.during(async () => {
          const { items, pagination } = await page(anna.token, "?per_page=100");
          expect([items.length, pagination.total]).toEqual([Math.min(total, 100), total]);
        });
        // The meter keeps the start of a statement: here the total and the page itself.
        own.push(statements.filter((statement) => /^SELECT (count\(\*\)::int AS total|sa\.id, sa\.name)/.test(statement)).length);
        all.push(statements.length);
      }
      expect(own).toEqual([2, 2, 2]);
      // Signing in and what runs beside it can differ by a few, but nothing is asked for each account.
      expect(Math.max(...all) - Math.min(...all)).toBeLessThan(10);
    } finally {
      await meter.close();
    }
  });
});
