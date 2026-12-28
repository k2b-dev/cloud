// Who calls, for every way to sign in: real credentials, Core's own dispatch, and two applications in a row.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Hono } from "hono";
import { decodeJwt } from "jose";
import { z } from "zod";
import type { OAuthScope } from "../../../apps/cloud/services/oauth/src/contracts";
import oauthRoutes from "../../../apps/cloud/services/oauth/src/oauth";
import * as clients from "../../../apps/cloud/services/oauth/src/service/clients";
import * as refreshTokens from "../../../apps/cloud/services/oauth/src/service/refresh-tokens";
import { appRegistry } from "../../../packages/cloud/src/_internal/registry";
import { type CapabilityDispatchParams, dispatchCapability } from "../../../packages/cloud/src/api/capabilities";
import { createIdentityChildInvocationRoutes } from "../../../packages/cloud/src/api/identity-child-invocation";
import { appAccess } from "../../../packages/cloud/src/contracts/app-access";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import {
  type AuthContext,
  actorCredentialScopeCeiling,
  auth,
  hasCredentialScope,
  type RequestAuthority,
  type RequestCaller,
  requireInvocation,
  resolveDisplayNames,
} from "../../../packages/cloud/src/server";
import { credentialAllows } from "../../../packages/cloud/src/services/app-access";
import { CODE_VERSION_MANDATE_WORKLOAD_TYPE, mandates } from "../../../packages/cloud/src/services/mandates";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import {
  createTestAppSession,
  createTestBrowserSignIn,
  createTestSession,
} from "../../../packages/cloud/src/services/session/session.test-fixture";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { meterSql } from "../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("request_caller");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

type Seen = { caller: RequestCaller; authority: RequestAuthority };
type Mandated = Pick<CapabilityDispatchParams, "mandate" | "codeRun" | "workloadRun">;

const FIRST = "callerone";
const SECOND = "callertwo";
const schemaHash = "a".repeat(64);
const picture = "b".repeat(64);

suiteFor(
  "database",
  "valkey",
  "nats",
)("who calls", () => {
  const seen: { direct?: Seen; first?: Seen; second?: Seen; firstStatus?: number; secondStatus?: number } = {};
  /** Runs in the first application, after it saw the call and before it asks the second one. */
  let beforeSecond: (() => Promise<unknown>) | undefined;
  /** Runs between Core's signature and the first application. */
  let beforeFirst: (() => Promise<unknown>) | undefined;
  let firstToken = "";
  let ownerId = "";
  let ownerNumber = 0;

  const look = (c: Parameters<typeof auth.getCaller>[0]): Seen => ({ caller: auth.getCaller(c), authority: auth.getAuthority(c) });

  const dependencies: CapabilityDispatchParams["dependencies"] = {
    getCapability: async (appId) => ({
      appId,
      appName: appId,
      appIcon: "ti ti-test-pipe",
      appDescription: "Fixture",
      endpoint: `http://${appId}.test/api/_internal/capabilities/v1`,
      manifest: {
        protocolVersion: 2,
        appId,
        manifestHash: schemaHash,
        types: [],
        actions: [],
        commands: [],
        queries: [
          {
            localId: "seen",
            title: "Seen",
            description: "Who calls",
            schemaHash,
            openWorld: false,
            inputSchema: z.toJSONSchema(z.object({}).strict()),
            dataSchema: z.toJSONSchema(z.object({}).strict()),
          },
        ],
      },
    }),
    fetch: async (input, init) => {
      const request = new Request(input, init);
      if (new URL(request.url).hostname !== `${FIRST}.test`) return second.fetch(request);
      firstToken = request.headers.get("authorization") ?? "";
      await beforeFirst?.();
      const answer = await first.fetch(request);
      seen.firstStatus = answer.status;
      return answer;
    },
  };
  const path = "/api/_internal/capabilities/v1/queries/seen";
  const invoked = (appId: string) => requireInvocation(() => ({ targetAppId: appId, operation: "capability.query:seen", schemaHash }));
  const core = createIdentityChildInvocationRoutes({ dispatch: (params) => dispatchCapability({ ...params, dependencies }) });
  const first = new Hono<AuthContext>().post(path, auth.readOnly, invoked(FIRST), async (c) => {
    seen.first = look(c);
    await beforeSecond?.();
    const answer = await core.request("/invoke-child", {
      method: "POST",
      headers: { authorization: c.req.header("authorization") ?? "", "content-type": "application/json" },
      body: JSON.stringify({ targetApp: SECOND, capabilityId: "seen", input: {} }),
    });
    seen.secondStatus = answer.status;
    return c.json({ data: {} });
  });
  const second = new Hono<AuthContext>().post(path, auth.readOnly, invoked(SECOND), (c) => {
    seen.second = look(c);
    return c.json({ data: {} });
  });
  const dispatch = (params: { authority: RequestAuthority } | Mandated) =>
    dispatchCapability({
      request: new Request("http://core.test/capability", { method: "POST" }),
      kind: "queries",
      origin: "http",
      appId: FIRST,
      capabilityId: "seen",
      input: {},
      dependencies,
      ...params,
    });
  const direct = new Hono<AuthContext>()
    .use(auth.requireRole("authenticated"))
    .get("/", (c) => {
      seen.direct = look(c);
      return c.body(null, 204);
    })
    .get("/unasked", (c) => c.body(null, 204));

  const headersOf = (credential: { bearer: string } | { cookie: string }): Record<string, string> =>
    "bearer" in credential
      ? { authorization: `Bearer ${credential.bearer}` }
      : { cookie: credential.cookie, "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin" };
  const signIn = async (credential: Parameters<typeof headersOf>[0], route = "/") =>
    direct.request(route, { headers: headersOf(credential) });

  /** The rights stay where they were: `accessSubject` decides them, and `person` is exactly its user. */
  const expectSameRights = ({ caller, authority }: Seen) => {
    const subject = authority.accessSubject;
    expect(caller.person?.id ?? null).toBe(subject.type === "user" ? subject.userId : null);
  };
  /** An application must not find the owner through an account that has rights of its own. */
  const expectNoPerson = ({ caller }: Seen) => {
    expect(caller.person).toBeNull();
    expect(JSON.stringify(caller)).not.toContain(ownerId);
  };
  const sorted = (caller: RequestCaller): RequestCaller => ({
    ...caller,
    credential: caller.credential && { ...caller.credential, scopes: caller.credential.scopes && [...caller.credential.scopes].sort() },
  });

  /** Signs in directly, then through Core at the first application, then from there at the second one. */
  const follow = async (credential: Parameters<typeof headersOf>[0], options: { secondStatus?: number } = {}) => {
    expect((await signIn(credential)).status).toBe(204);
    const start = seen.direct!;
    expect((await dispatch({ authority: start.authority })).status).toBe(200);
    expect(seen.secondStatus).toBe(options.secondStatus ?? 200);
    for (const step of [start, seen.first!, ...(seen.second ? [seen.second] : [])]) expectSameRights(step);
    // One hop, then the next: only who passed the request on differs.
    expect(start.caller).toMatchObject({ relayedBy: null, mandate: null });
    expect(sorted(seen.first!.caller)).toEqual({ ...sorted(start.caller), relayedBy: "core" });
    if (seen.second) expect(sorted(seen.second.caller)).toEqual({ ...sorted(start.caller), relayedBy: FIRST });
    return start;
  };

  const createOwner = async () => {
    const [user] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin, avatar_kind, avatar_data_url, avatar_hash)
      VALUES (${`request-caller-${++ownerNumber}`}, 'local', 'user', 'Mia Muster', true, 'photo', 'data:image/png;base64,AAAA', ${picture})
      RETURNING id`;
    return user!.id;
  };
  const createAccount = async (kind: "resource_bound" | "standalone" | "code", name: string, title: string | null = null) => {
    const bound = kind === "resource_bound";
    const [account] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, title, kind, app_id, resource_type, resource_id, created_by, avatar_kind, avatar_data_url, avatar_hash)
      VALUES (${name}, ${title}, ${kind}, ${bound ? FIRST : null}, ${bound ? "box" : null}, ${bound ? crypto.randomUUID() : null}, ${ownerId}::uuid,
        'photo', 'data:image/png;base64,AAAA', ${picture})
      RETURNING id`;
    return account!.id;
  };
  const owner = async (id = ownerId) => {
    const user = await loadCurrentUser({ userId: id });
    if (!user) throw new Error("The owner is missing");
    return user;
  };
  const inOneHour = () => new Date(Date.now() + 3_600_000).toISOString();
  const personalKey = async (userId = ownerId, expiresAt = inOneHour()) => {
    const created = await serviceAccountCredentials.createUserApiToken({
      user: await owner(userId),
      browserSignIn: await createTestBrowserSignIn(userId),
      name: "Personal",
      expiresAt,
    });
    if (!created.ok) throw new Error(created.error.message);
    return created.data;
  };
  /** An account of each owner with a key: `null` for a new one, a list for one from before. */
  const keyOf = async (owner: "person" | "object" | "organization", scopes: string[] | null) => {
    const account =
      owner === "person"
        ? await serviceAccounts.createUserDelegated({ name: "Laptop", delegatedUserId: ownerId })
        : {
            ok: true as const,
            data: { id: await createAccount(owner === "object" ? "resource_bound" : "standalone", crypto.randomUUID()) },
          };
    if (!account.ok) throw new Error(account.error.message);
    const created = await serviceAccountCredentials.createApiToken({ serviceAccountId: account.data.id, name: "Laptop", scopes });
    if (!created.ok) throw new Error(created.error.message);
    return created.data;
  };
  /** What an application asks about the limit of a key: through Cloud, and by comparing names itself. */
  const limitAt = ({ caller, authority }: Seen, appId: string) => ({
    scopes: caller.credential?.scopes,
    admitted: credentialAllows(authority, appId),
    ceiling: actorCredentialScopeCeiling(authority, appId),
    mayWrite: hasCredentialScope(authority, appId, "write"),
    names: [...authority.scopes, ...(authority.actor.kind === "service_account" ? authority.actor.scopes : [])],
  });
  const accessToken = async (body: Record<string, string>) => {
    const answer = await oauthRoutes.request("/oauth/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": uniqueCallerAddress() },
      body: new URLSearchParams(body),
    });
    expect(answer.status).toBe(200);
    return z.object({ access_token: z.string() }).parse(await answer.json()).access_token;
  };
  const personToken = async (scopes: OAuthScope[]) => {
    const client = await clients.getByClientId({ clientId: "cloud-cli" });
    if (!client) throw new Error("The command line client is missing");
    const refresh = await refreshTokens.reserve({ userId: ownerId, authEpoch: 0, client, scopes, expiresAt: new Date(inOneHour()) });
    await sql`UPDATE oauth.refresh_token_families SET status = 'active' WHERE id = ${refresh.familyId}::uuid`;
    return accessToken({ grant_type: "refresh_token", client_id: "cloud-cli", refresh_token: refresh.refreshToken });
  };
  const clientToken = async (serviceAccountId: string) => {
    const client = await clients.create({
      actor: await owner(),
      data: {
        name: `Client ${crypto.randomUUID()}`,
        redirectUris: [],
        scopes: ["read"],
        audiences: ["cloud"],
        serviceAccountId,
        allowedProfiles: ["user"],
        accessMode: "profiles",
        allowedUserIds: [],
        allowedGroupIds: [],
        isPublic: false,
      },
    });
    if (!client.ok) throw new Error(client.error);
    const { clientId, clientSecret } = client.data;
    const token = await accessToken({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret ?? "" });
    return { clientId, token };
  };
  const endOf = (token: string) => new Date(decodeJwt(token).exp! * 1_000).toISOString();
  const createMandate = async (subject: { type: "user" | "service_account"; id: string }, workloadType: string) => {
    const code = workloadType === CODE_VERSION_MANDATE_WORKLOAD_TYPE;
    const created = await mandates.create({
      authority: { kind: "admin", userId: ownerId },
      subject,
      ownerAppId: "core",
      workloadType,
      workloadId: crypto.randomUUID(),
      policy: {
        version: 1,
        apps: [FIRST, SECOND],
        operations: ["capability.query:seen"],
        actions: "deny",
        ...(code ? { grants: [{ appId: FIRST, capabilityId: "seen", kind: "query", fixedInput: {} }] } : {}),
      },
    });
    if (!created.ok) throw new Error(created.error.message);
    const { id, revision } = created.data;
    const run: Mandated = {
      mandate: { mandateId: id, mandateRevision: revision, ownerAppId: "core" },
      ...(code ? { codeRun: true, workloadRun: "run-1" } : {}),
    };
    return { id, revision, run };
  };

  const personAccount = () => ({ kind: "person" as const, id: ownerId, name: "Mia Muster", avatarHash: picture });

  beforeAll(async () => {
    ownerId = await createOwner();
    // Core owns the lasting orders, so it is registered too.
    for (const id of ["core", FIRST, SECOND])
      await appRegistry().upsert({
        key: `apps/${id}`,
        value: {
          id,
          name: id,
          icon: "ti ti-test-pipe",
          description: "Fixture",
          baseUrl: `http://${id}.test`,
          routes: [`/api/${id}`],
          access: appAccess.signedIn(),
        },
      });
  });
  afterEach(() => {
    beforeFirst = beforeSecond = undefined;
    for (const key of ["direct", "first", "second", "firstStatus", "secondStatus"] as const) delete seen[key];
  });
  afterAll(async () => {
    for (const id of ["core", FIRST, SECOND]) await appRegistry().delete({ key: `apps/${id}` });
  });

  test("a browser", async () => {
    const token = await createTestSession(ownerId);
    const { caller } = await follow({ cookie: `session_token=${token}` });
    expect(caller).toMatchObject({
      account: personAccount(),
      person: { id: ownerId },
      credential: { kind: "session", id: null, scopes: null, expiresAt: endOf(token) },
    });
    expect(caller.person?.roles).toContain("admin");
  });

  test("a phone never brings the administrator role, also not through other applications", async () => {
    const { token } = await createTestAppSession(ownerId);
    const { caller } = await follow({ cookie: `pwa_session=${token}` });
    expect(caller).toMatchObject({
      account: personAccount(),
      person: { id: ownerId },
      credential: { kind: "mobile", id: null, scopes: null, expiresAt: endOf(token) },
    });
    for (const step of [seen.direct, seen.first, seen.second]) expect(step?.caller.person?.roles).not.toContain("admin");
  });

  test("a person through OAuth keeps the program, its limit and its end over two applications", async () => {
    const token = await personToken(["openid", "read"]);
    const { caller } = await follow({ bearer: token });
    expect(sorted(caller)).toMatchObject({
      account: personAccount(),
      person: { id: ownerId },
      credential: { kind: "oauth", id: "cloud-cli", scopes: ["openid", "read"], expiresAt: endOf(token) },
    });
    for (const step of [seen.direct, seen.first, seen.second])
      expect(hasCredentialScope(step!.authority, SECOND, "write", "admin")).toBe(false);
  });

  test("an OAuth client with a service account", async () => {
    const id = await createAccount("standalone", "Nightly report");
    const { clientId, token } = await clientToken(id);
    const start = await follow({ bearer: token });
    expect(start.caller).toEqual({
      account: { kind: "service_account", id, name: "Nightly report", avatarHash: picture, ownerName: null },
      person: null,
      credential: { kind: "oauth", id: clientId, scopes: ["read"], expiresAt: endOf(token) },
      relayedBy: null,
      mandate: null,
    });
    expectNoPerson(start);
  });

  test("an API key of a person", async () => {
    const { credential, token } = await personalKey();
    const { caller } = await follow({ bearer: token });
    expect(caller).toMatchObject({
      account: { kind: "service_account", id: credential.serviceAccountId, ownerName: "Mia Muster" },
      person: { id: ownerId },
      credential: { kind: "api_key", id: credential.id, scopes: null, expiresAt: credential.expiresAt },
    });
  });

  test("an API key of an object, also at an application that does not own the object", async () => {
    const id = await createAccount("resource_bound", "Box import");
    const created = await serviceAccountCredentials.createResourceApiToken({
      serviceAccountId: id,
      actor: await owner(),
      name: "Import",
      scopes: ["read"],
    });
    if (!created.ok) throw new Error(created.error.message);
    const start = await follow({ bearer: created.data.token });
    expect(start.caller).toEqual({
      account: { kind: "service_account", id, name: "Box import", avatarHash: picture, ownerName: null },
      person: null,
      credential: { kind: "api_key", id: created.data.credential.id, scopes: ["read"], expiresAt: null },
      relayedBy: null,
      mandate: null,
    });
    for (const step of [start, seen.first!, seen.second!]) expectNoPerson(step);
  });

  test.each<{ key: string; scopes: string[] | null }>([
    { key: "with scopes", scopes: ["read", "write"] },
    { key: "without scopes", scopes: null },
  ])("an account of a person with rights of its own shows whose it is and brings nothing of them, key $key", async ({ scopes }) => {
    const account = await serviceAccounts.createOwnOfPerson({ name: "Backup", userId: ownerId, createdBy: ownerId });
    if (!account.ok) throw new Error(account.error.message);
    const created = await serviceAccountCredentials.createApiToken({
      serviceAccountId: account.data.id,
      name: "Backup",
      scopes,
    });
    if (!created.ok) throw new Error(created.error.message);
    const start = await follow({ bearer: created.data.token });
    expect(start.caller).toEqual({
      account: { kind: "service_account", id: account.data.id, name: "Backup", avatarHash: null, ownerName: "Mia Muster" },
      person: null,
      credential: { kind: "api_key", id: created.data.credential.id, scopes, expiresAt: null },
      relayedBy: null,
      mandate: null,
    });
    for (const step of [start, seen.first!, seen.second!]) expectNoPerson(step);
  });

  // The sign-in was fine. Only the check of the caller at each application can still stop the call.
  describe.each<{ whose: string; keyFor: (userId: string) => Promise<string> }>([
    {
      whose: "an account with rights of its own",
      keyFor: async (userId) => {
        const account = await serviceAccounts.createOwnOfPerson({ name: "Backup", userId, createdBy: userId });
        if (!account.ok) throw new Error(account.error.message);
        const created = await serviceAccountCredentials.createApiToken({ serviceAccountId: account.data.id, name: "Backup", scopes: null });
        if (!created.ok) throw new Error(created.error.message);
        return created.data.token;
      },
    },
    { whose: "a personal key", keyFor: async (userId) => (await personalKey(userId)).token },
  ])("the owner of $whose may no longer sign in while the call is on its way", ({ keyFor }) => {
    test.each([
      { change: "locked", set: sql`status = 'locked'` },
      { change: "expired", set: sql`account_expires = now() - interval '1 second'` },
    ])("$change", async ({ set }) => {
      const end = (userId: string) => () => sql`UPDATE auth.users SET ${set} WHERE id = ${userId}::uuid`;
      const call = async (at: "first" | "second") => {
        const userId = await createOwner();
        expect((await signIn({ bearer: await keyFor(userId) })).status).toBe(204);
        if (at === "first") beforeFirst = end(userId);
        else beforeSecond = end(userId);
        await dispatch({ authority: seen.direct!.authority });
      };
      await call("first");
      expect(seen.firstStatus).toBe(401);
      expect(seen.first).toBeUndefined();
      beforeFirst = undefined;
      await call("second");
      expect(seen.first).toBeDefined();
      expect(seen.secondStatus).toBe(403);
      expect(seen.second).toBeUndefined();
    });
  });

  test("an API key of the organization", async () => {
    const id = await createAccount("standalone", "Warehouse");
    const expiresAt = inOneHour();
    const created = await serviceAccountCredentials.createStandaloneApiToken({
      serviceAccountId: id,
      actor: await owner(),
      name: "Warehouse",
      scopes: ["read", "write"],
      expiresAt,
    });
    if (!created.ok) throw new Error(created.error.message);
    const start = await follow({ bearer: created.data.token });
    expect(start.caller).toMatchObject({
      account: { kind: "service_account", id, name: "Warehouse", ownerName: null },
      person: null,
      credential: { kind: "api_key", id: created.data.credential.id, scopes: ["read", "write"], expiresAt },
    });
    expectNoPerson(start);
  });

  test("a key without scopes has no limit of its own, over two applications", async () => {
    const noLimit = { scopes: null, admitted: true, ceiling: "admin" as const, mayWrite: true, names: [] };
    // The key of a person from before says the same with an empty list.
    for (const scopes of [null, []]) {
      await follow({ bearer: (await keyOf("person", scopes)).token });
      expect(limitAt(seen.first!, FIRST)).toEqual(noLimit);
      expect(limitAt(seen.second!, SECOND)).toEqual(noLimit);
      // An OAuth program without a scope loses the administrator role on the way, a key without scopes does not.
      for (const step of [seen.direct, seen.first, seen.second]) expect(step?.caller.person?.roles).toContain("admin");
    }
    const { credential, token } = await keyOf("organization", null);
    const start = await follow({ bearer: token });
    expect(limitAt(start, FIRST)).toEqual(noLimit);
    expect(limitAt(seen.first!, FIRST)).toEqual(noLimit);
    expect(limitAt(seen.second!, SECOND)).toEqual(noLimit);
    expectNoPerson(start);
    // An application with an older `@k2b/cloud` expects a list here and refuses the whole call.
    expect(decodeJwt(firstToken.replace("Bearer ", ""))).toMatchObject({ credential_id: credential.id, scopes: null });

    seen.second = undefined;
    await follow({ bearer: (await keyOf("object", null)).token }, { secondStatus: 403 });
    expect(limitAt(seen.first!, FIRST)).toEqual(noLimit);
    expect(limitAt(seen.first!, SECOND)).toMatchObject({ admitted: false });
    expect(seen.second).toBeUndefined();
  });

  test("an empty list from before still opens nothing at an object or for the organization", async () => {
    for (const owner of ["object", "organization"] as const) {
      expect((await signIn({ bearer: (await keyOf(owner, [])).token })).status).toBe(204);
      expect(limitAt(seen.direct!, FIRST), owner).toEqual({ scopes: [], admitted: false, ceiling: "none", mayWrite: false, names: [] });
      expect((await dispatch({ authority: seen.direct!.authority })).status, owner).toBe(403);
      expect(seen.first, owner).toBeUndefined();
    }
  });

  test("a key that gets another limit on the way ends the call", async () => {
    for (const [from, to] of [
      [null, "{}"],
      [["read"], null],
    ] as const) {
      const { credential, token } = await keyOf("organization", from && [...from]);
      expect((await signIn({ bearer: token })).status).toBe(204);
      beforeSecond = () => sql`UPDATE auth.service_account_credentials SET scopes = ${to}::text[] WHERE id = ${credential.id}::uuid`;
      await dispatch({ authority: seen.direct!.authority });
      expect(seen.first).toBeDefined();
      expect(seen.secondStatus).toBe(403);
      expect(seen.second).toBeUndefined();
    }
  });

  test("Code of a person acts as the person, under its order and without a sign-in", async () => {
    const order = await createMandate({ type: "user", id: ownerId }, CODE_VERSION_MANDATE_WORKLOAD_TYPE);
    expect((await dispatch(order.run)).status).toBe(200);
    expectSameRights(seen.first!);
    expect(seen.first!.caller).toMatchObject({
      account: personAccount(),
      person: { id: ownerId },
      credential: null,
      relayedBy: "core",
      mandate: { id: order.id, revision: order.revision },
    });
  });

  test("Code of an object is called by its title and has no person", async () => {
    const id = await createAccount("code", `code:${FIRST}.box:1`, "Invoices");
    const order = await createMandate({ type: "service_account", id }, CODE_VERSION_MANDATE_WORKLOAD_TYPE);
    expect((await dispatch(order.run)).status).toBe(200);
    expectSameRights(seen.first!);
    expect(seen.first!.caller).toEqual({
      account: { kind: "service_account", id, name: "Invoices", avatarHash: picture, ownerName: null },
      person: null,
      credential: null,
      relayedBy: "core",
      mandate: { id: order.id, revision: order.revision },
    });
    expectNoPerson(seen.first!);
    // A history saves the id. Named from it, the account does not tell the title to people who do not manage the object.
    const [shown] = await resolveDisplayNames([{ principal: { type: "service_account", serviceAccountId: id } }], { locale: "en" });
    expect(shown?.displayName).toBe("Code of a resource");
  });

  test("another lasting order stays the same over two applications", async () => {
    const order = await createMandate({ type: "user", id: ownerId }, "fixture.report");
    expect((await dispatch(order.run)).status).toBe(200);
    expect(seen.secondStatus).toBe(200);
    expect(seen.first!.caller).toMatchObject({ credential: null, relayedBy: "core", mandate: { id: order.id, revision: order.revision } });
    expect(seen.second!.caller).toEqual({ ...seen.first!.caller, relayedBy: FIRST });
  });

  test("an expired or revoked key and a deleted owner end the call at every step", async () => {
    const ownerOfKey = await createOwner();
    const attempts: [string, (credentialId: string) => Promise<unknown>][] = [
      ["expired", (id) => sql`UPDATE auth.service_account_credentials SET expires_at = now() - interval '1 second' WHERE id = ${id}::uuid`],
      ["revoked", (id) => sql`UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now() WHERE id = ${id}::uuid`],
      ["owner deleted", () => sql`DELETE FROM auth.users WHERE id = ${ownerOfKey}::uuid`],
    ];
    for (const [label, end] of attempts) {
      const { credential, token } = await personalKey(ownerOfKey);
      expect((await signIn({ bearer: token })).status, label).toBe(204);
      beforeSecond = () => end(credential.id);
      await dispatch({ authority: seen.direct!.authority });
      expect(seen.secondStatus, label).toBe(403);
      expect(seen.second, label).toBeUndefined();
      expect((await signIn({ bearer: token })).status, label).toBe(401);
    }
  });

  test("a deleted OAuth client ends a call that Core already signed, at either application", async () => {
    const id = await createAccount("standalone", "Deleted client");
    for (const at of ["first", "second"] as const) {
      const { clientId, token } = await clientToken(id);
      expect((await signIn({ bearer: token })).status).toBe(204);
      const end = () => sql`DELETE FROM oauth.clients WHERE client_id = ${clientId}`;
      beforeFirst = at === "first" ? end : undefined;
      beforeSecond = at === "second" ? end : undefined;
      await dispatch({ authority: seen.direct!.authority });
      if (at === "first") expect(seen.first).toBeUndefined();
      else expect(seen.secondStatus).toBe(403);
      expect(seen.second).toBeUndefined();
    }
  });

  test("asking who calls costs no query", async () => {
    const session = { cookie: `session_token=${await createTestSession(ownerId)}` };
    const key = { bearer: (await personalKey()).token };
    const meter = await meterSql();
    try {
      for (const credential of [session, key]) {
        // The first request fills the process caches.
        await signIn(credential);
        const unasked = await meter.during(() => signIn(credential, "/unasked"));
        const asked = await meter.during(() => signIn(credential));
        expect(unasked.length).toBeGreaterThan(0);
        expect(asked).toEqual(unasked);
      }
      const invocation = new Hono<AuthContext>()
        .post("/unasked", auth.readOnly, invoked(FIRST), (c) => c.body(null, 204))
        .post("/", auth.readOnly, invoked(FIRST), (c) => c.json(auth.getCaller(c)));
      await dispatch({ authority: seen.direct!.authority });
      const call = (route: string) =>
        meter.during(async () =>
          expect((await invocation.request(route, { method: "POST", headers: { authorization: firstToken } })).ok).toBe(true),
        );
      const unasked = await call("/unasked");
      expect(unasked.length).toBeGreaterThan(0);
      expect(await call("/")).toEqual(unasked);
    } finally {
      await meter.close();
    }
  });
});
