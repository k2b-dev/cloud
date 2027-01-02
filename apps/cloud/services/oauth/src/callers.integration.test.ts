import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sql } from "@k2b/cloud";
import { PWA_COOKIES } from "@k2b/cloud/contracts";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { prepareIdentitySigner } from "@k2b/cloud/services/identity/key-ring";
import { getIdentityRuntimeConfig } from "@k2b/cloud/services/identity/runtime-config";
import { createTestAppSession, createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { useTestSettings } from "@k2b/cloud/services/settings/settings.test-fixture";
import { Hono } from "hono";
import { SignJWT } from "jose";
import { registerSsrTestPlugin } from "../../../../../packages/ui/test/ssr-test-plugin";
import { uniqueCallerAddress } from "../../../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../../../scripts/fixtures/code-account";
import { asCore } from "../../../../../scripts/fixtures/platform";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../../../scripts/fixtures/test-infra";
import type { CreateOAuthClient } from "./contracts";
import { migrate } from "./migrate";
import { oauth } from "./service/oauth";

// What OAuth answers to each sort of account: the administration, the pages where a person decides, and the accounts
// that a client may sign in as. The database, the sign-ins and the middleware are real.
if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("oauth_callers");
  afterAll(() => database.drop());
}
// After the database: the keys that sign a token have to stand where Cloud looks for them.
await import("../../../../../scripts/fixtures/authorization-preload");
const root = mkdtempSync(join(tmpdir(), "oauth-callers-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
registerSsrTestPlugin({ dev: true, rootDir: root });

type Headers = Record<string, string>;
const ORIGIN = "http://localhost:3000";
const CALLBACK = "https://client.example.test/callback";
const ANNA = "Anna Muster";
const BEN = "Ben Beispiel";

suiteFor(
  "database",
  "valkey",
  "nats",
)("who calls OAuth", () => {
  // Every test asks many routes as the same few accounts, and the limit counts them by account.
  useTestSettings({ "app.url": ORIGIN, "security.rate_limit_per_second": 1000 });
  const cloud = new Hono();
  let anna: string;
  let ben: string;

  beforeAll(async () => {
    await migrate();
    // The page of a refusal stands in the frame of Cloud, which needs the list of applications.
    cloud.use("*", async (c, next) => {
      c.set("runtime" as never, { apps: [] } as never);
      await next();
    });
    cloud.route("/api/oauth", (await import("./api")).default);
    cloud.route("/", (await import("./frontend")).default);
    const person = (name: string, admin: boolean) =>
      insert(sql`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
        VALUES (${`callers-${crypto.randomUUID()}`}, 'local', 'user', ${name}, ${admin}) RETURNING id`);
    [anna, ben] = [await person(ANNA, true), await person(BEN, false)];
  });

  const insert = async (query: Promise<{ id: string }[]>) => {
    const [row] = await query;
    if (!row) throw new Error("The row is missing");
    return row.id;
  };
  const allRightsOf = (userId: string) =>
    insert(sql`INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
      VALUES ('Laptop', 'user_delegated', ${userId}::uuid) RETURNING id`);
  const ownOf = (userId: string) =>
    insert(sql`INSERT INTO auth.service_accounts (name, owned_by_user_id, account_access)
      VALUES ('Backup', ${userId}::uuid, 'own') RETURNING id`);
  const accountAt = (appId: string, type: string, id: string) =>
    insert(sql`INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES (${`At ${type}`}, 'resource_bound', ${appId}, ${type}, ${id}) RETURNING id`);
  const ofTheOrganization = (kind: "standalone" | "agent") =>
    insert(sql`INSERT INTO auth.service_accounts (name, kind) VALUES (${`Import ${crypto.randomUUID()}`}, ${kind}) RETURNING id`);

  const session = async (userId: string): Promise<Headers> => ({ cookie: `session_token=${await createTestSession(userId)}` });
  const phone = async (userId: string): Promise<Headers> => ({
    cookie: `${PWA_COOKIES.session}=${(await createTestAppSession(userId)).token}`,
  });
  const keyOf = async (accountId: string, scopes: string[] | null = null): Promise<Headers> => {
    const key = await asCore(() => serviceAccountCredentials.createApiToken({ serviceAccountId: accountId, name: "Key", scopes }));
    if (!key.ok) throw new Error(key.error.message);
    return { authorization: `Bearer ${key.data.token}` };
  };
  const token = async (claims: Record<string, unknown>, subject: string): Promise<Headers> => {
    const signer = await prepareIdentitySigner("oauth");
    const { issuer } = await getIdentityRuntimeConfig();
    const signed = await new SignJWT({ token_use: "access", client_id: "cloud-cli", scope: "read write admin", ...claims })
      .setProtectedHeader({ alg: "RS256", kid: signer.kid, typ: "JWT" })
      .setIssuer(issuer)
      .setAudience("cloud")
      .setSubject(subject)
      .setIssuedAt()
      .setExpirationTime("5m")
      .sign(signer.key);
    return { authorization: `Bearer ${signed}` };
  };
  const programOf = async (userId: string) => {
    const [row] = await sql<{ epoch: string }[]>`SELECT auth_epoch AS epoch FROM auth.users WHERE id = ${userId}::uuid`;
    return token({ id: userId, auth_epoch: Number(row!.epoch) }, userId);
  };

  /** Everybody who asks. Anna is an administrator, Ben is not. Code has no key and signs in nowhere. */
  const everybody = async () => {
    const itself = await accountAt("notebooks", "cloud.app", "notebooks");
    return {
      "Anna in the browser": await session(anna),
      "the phone of Anna": await phone(anna),
      "a program that Anna connected": await programOf(anna),
      "a key with all rights of Anna": await keyOf(await allRightsOf(anna)),
      "a key of Anna that only reads": await keyOf(await allRightsOf(anna), ["read"]),
      "Ben in the browser": await session(ben),
      "a key with all rights of Ben": await keyOf(await allRightsOf(ben)),
      "an account of Anna with rights of its own": await keyOf(await ownOf(anna)),
      "an account of an object": await keyOf(await accountAt("notebooks", "notebook", crypto.randomUUID())),
      "an account of the organization": await keyOf(await ofTheOrganization("standalone")),
      "the account with which an app signs in": await token({ service_account_id: itself }, itself),
      nobody: {},
    } satisfies Record<string, Headers>;
  };
  type Who = keyof Awaited<ReturnType<typeof everybody>>;
  type Row<T> = Record<Who, T>;
  /** Every account with rights of its own gets the same answer. */
  const accounts = <T>(answer: T) => ({
    "an account of Anna with rights of its own": answer,
    "an account of an object": answer,
    "an account of the organization": answer,
    "the account with which an app signs in": answer,
  });

  const send = (headers: Headers, method: string, path: string, body?: { json: unknown } | { form: Record<string, string> }) =>
    cloud.request(`${ORIGIN}${path}`, {
      method,
      headers: {
        ...headers,
        origin: ORIGIN,
        "accept-language": "en",
        "x-forwarded-for": uniqueCallerAddress(),
        ...(body && "json" in body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: "json" in body ? JSON.stringify(body.json) : new URLSearchParams(body.form) } : {}),
    });

  const clientData = (changes: Partial<CreateOAuthClient> = {}): CreateOAuthClient => ({
    name: `Client ${crypto.randomUUID()}`,
    redirectUris: [CALLBACK],
    scopes: ["openid"],
    audiences: ["cloud"],
    allowedProfiles: ["user"],
    accessMode: "profiles",
    allowedUserIds: [],
    allowedGroupIds: [],
    isPublic: false,
    ...changes,
  });
  const administrator = () => ({ id: anna, uid: "anna", provider: "local" as const, roles: ["admin"] });
  const createClient = async (changes?: Partial<CreateOAuthClient>) => {
    const created = await oauth.clients.create({ data: clientData(changes), actor: administrator() });
    if (!created.ok) throw new Error(created.error);
    return created.data;
  };

  test("only the rights of an administrator change a client", async () => {
    const changes: { route: string; body?: () => unknown; done: number }[] = [
      { route: "POST /", body: () => clientData(), done: 200 },
      { route: "PUT /:id", body: () => ({ description: "Changed" }), done: 200 },
      { route: "POST /:id/regenerate-secret", done: 200 },
      { route: "DELETE /:id/connections/:userId", done: 200 },
      { route: "DELETE /:id/connections", done: 200 },
      { route: "DELETE /:id", done: 200 },
    ];
    const callers = Object.entries(await everybody()) as [Who, Headers][];
    for (const { route, body, done } of changes) {
      const expected: Row<number> = {
        "Anna in the browser": done,
        // The phone signs in without the role of an administrator.
        "the phone of Anna": 403,
        "a program that Anna connected": done,
        "a key with all rights of Anna": done,
        "a key of Anna that only reads": 403,
        "Ben in the browser": 403,
        "a key with all rights of Ben": 403,
        ...accounts(403),
        nobody: 401,
      };
      const [method, path] = route.split(" ") as [string, string];
      for (const [who, headers] of callers) {
        const client = await createClient();
        const at = `/api/oauth${path.replace(":id", client.id).replace(":userId", ben).replace(/\/$/, "")}`;
        const { status } = await send(headers, method, at, body && { json: body() });
        expect({ route, who, status }).toEqual({ route, who, status: expected[who] });
      }
    }
  }, 120_000);

  /** Where an answer leads, or its status with the name of the person that the page shows. */
  const outcome = async (answer: Response) => {
    const location = answer.headers.get("location");
    if (location) {
      const { pathname, searchParams } = new URL(location, ORIGIN);
      const said = searchParams.get("error") ?? searchParams.get("result") ?? (searchParams.has("code") ? "with a code" : null);
      return [pathname, said].filter(Boolean).join(" ");
    }
    const html = await answer.text();
    return [answer.status, ...[ANNA, BEN].filter((name) => html.includes(name)).map((name) => `for ${name}`)].join(" ");
  };
  const firstParty = async (profile: "user" | "guest") => {
    const clientId = `callers-${crypto.randomUUID()}`;
    await sql`INSERT INTO oauth.clients
        (name, client_id, redirect_uris, scopes, is_public, allow_device_grant, registration_kind, allowed_profiles)
      VALUES (${`Garden ${clientId}`}, ${clientId}, ARRAY[${CALLBACK}], ARRAY['openid'], true, true, 'first_party', ARRAY[${profile}])`;
    const client = await oauth.clients.getByClientId({ clientId });
    if (!client) throw new Error("The client is missing");
    return client;
  };

  test("a person decides about an application in the browser, and nobody else does", async () => {
    const [allowed, guestsOnly] = [await firstParty("user"), await firstParty("guest")];
    const consentOfAnna = () =>
      oauth.consent.create({
        userId: anna,
        clientId: allowed.clientId,
        redirectUri: CALLBACK,
        scopes: ["openid"],
        resource: null,
        codeChallenge: "c".repeat(64),
        codeChallengeMethod: "S256",
      });
    const device = (client = allowed) => oauth.device.create({ client, scopes: ["openid"] });

    const pages: { page: string; ask: (headers: Headers) => Promise<Response>; expected: Row<string> }[] = [
      {
        page: "the request for consent",
        ask: async (headers) => send(headers, "GET", `/oauth/consent?request=${await consentOfAnna()}`),
        expected: {
          "Anna in the browser": `200 for ${ANNA}`,
          "the phone of Anna": `200 for ${ANNA}`,
          "a program that Anna connected": `200 for ${ANNA}`,
          "a key with all rights of Anna": "200",
          "a key of Anna that only reads": "200",
          "Ben in the browser": "/oauth/error consent_invalid",
          "a key with all rights of Ben": "/oauth/error consent_invalid",
          ...accounts("403"),
          nobody: "/auth/login",
        },
      },
      {
        page: "the answer to the request for consent",
        ask: async (headers) => send(headers, "POST", "/oauth/consent", { form: { request: await consentOfAnna(), decision: "approve" } }),
        expected: {
          "Anna in the browser": "/callback with a code",
          "the phone of Anna": "/oauth/error web_session_required",
          "a program that Anna connected": "/oauth/error web_session_required",
          "a key with all rights of Anna": "/oauth/error web_session_required",
          "a key of Anna that only reads": "403",
          "Ben in the browser": "/oauth/error consent_invalid",
          "a key with all rights of Ben": "/oauth/error web_session_required",
          ...accounts("403"),
          nobody: "401",
        },
      },
      {
        page: "the code of a device",
        ask: async (headers) => send(headers, "GET", `/oauth/device?user_code=${(await device()).userCode}`),
        expected: {
          "Anna in the browser": `200 for ${ANNA}`,
          "the phone of Anna": `403 for ${ANNA}`,
          "a program that Anna connected": `403 for ${ANNA}`,
          "a key with all rights of Anna": "403",
          "a key of Anna that only reads": "403",
          "Ben in the browser": `200 for ${BEN}`,
          "a key with all rights of Ben": "403",
          ...accounts("403"),
          nobody: "/auth/login",
        },
      },
      {
        page: "the answer to the code of a device",
        ask: async (headers) => {
          const request = await oauth.device.createConfirmation({ deviceAuthorizationId: (await device()).id, userId: anna });
          return send(headers, "POST", "/oauth/device", { form: { request, decision: "approve" } });
        },
        expected: {
          "Anna in the browser": "/oauth/device approved",
          "the phone of Anna": "/oauth/error web_session_required",
          "a program that Anna connected": "/oauth/error device_session_required",
          "a key with all rights of Anna": "/oauth/error device_session_required",
          "a key of Anna that only reads": "403",
          "Ben in the browser": "/oauth/device expired",
          "a key with all rights of Ben": "/oauth/error device_session_required",
          ...accounts("403"),
          nobody: "401",
        },
      },
      {
        page: "the question before signing out",
        ask: async (headers) => send(headers, "GET", "/oauth/logout"),
        expected: {
          "Anna in the browser": `200 for ${ANNA}`,
          "the phone of Anna": `200 for ${ANNA}`,
          "a program that Anna connected": `200 for ${ANNA}`,
          "a key with all rights of Anna": "200",
          "a key of Anna that only reads": "200",
          "Ben in the browser": `200 for ${BEN}`,
          "a key with all rights of Ben": "200",
          ...accounts("200"),
          nobody: "200",
        },
      },
    ];
    const callers = Object.entries(await everybody()) as [Who, Headers][];
    for (const { page, ask, expected } of pages)
      for (const [who, headers] of callers)
        expect({ page, who, answer: await outcome(await ask(headers)) }).toEqual({ page, who, answer: expected[who] });

    // The page of a refusal names the application only to the person who was refused.
    const named: Row<boolean> = {
      "Anna in the browser": true,
      "the phone of Anna": true,
      "a program that Anna connected": true,
      "a key with all rights of Anna": false,
      "a key of Anna that only reads": false,
      "Ben in the browser": true,
      "a key with all rights of Ben": false,
      ...accounts(false),
      nobody: false,
    };
    const { id: refused } = await device(guestsOnly);
    for (const [who, headers] of callers) {
      const answer = await send(headers, "GET", `/oauth/error?error=account_not_allowed&request=${refused}`);
      const names = (await answer.text()).includes(guestsOnly.name);
      expect({ who, status: answer.status, names }).toEqual({ who, status: 200, names: named[who] });
    }
  }, 120_000);

  test("a client signs in as an account of an object, of an app or of the organization, and as no other", async () => {
    const sorts: { who: string; account: string; may: boolean; kind?: string }[] = [
      { who: "of an object", account: await accountAt("notebooks", "notebook", crypto.randomUUID()), may: true, kind: "resource_bound" },
      { who: "with which an app signs in", account: await accountAt("files", "cloud.app", "files"), may: true, kind: "resource_bound" },
      { who: "of the organization", account: await ofTheOrganization("standalone"), may: true, kind: "standalone" },
      { who: "of the organization, once an agent", account: await ofTheOrganization("agent"), may: true, kind: "agent" },
      { who: "with all rights of a person", account: await allRightsOf(anna), may: false },
      { who: "of a person with rights of its own", account: await ownOf(anna), may: false },
      { who: "of Code", account: (await insertCodeAccount(`demo.item:${crypto.randomUUID()}`)).id, may: false },
    ];
    for (const { who, account, may, kind } of sorts) {
      const binding = { serviceAccountId: account, redirectUris: [], allowedProfiles: [] };
      const created = await oauth.clients.create({ data: clientData(binding), actor: administrator() });
      expect({ who, created: created.ok || created.status }).toEqual({ who, created: may || 400 });
      const client = await createClient();
      const updated = await oauth.clients.update({ id: client.id, data: { serviceAccountId: account }, actor: administrator() });
      expect({ who, updated: updated.ok || updated.status }).toEqual({ who, updated: may || 400 });

      // A client may hold an account that it could not take today. It gets no token for it.
      await sql`UPDATE oauth.clients SET service_account_id = ${account}::uuid WHERE id = ${client.id}::uuid`;
      const answer = await send({}, "POST", "/oauth/token", {
        form: { grant_type: "client_credentials", client_id: client.clientId, client_secret: client.clientSecret },
      });
      const body = await answer.json();
      expect({ who, status: answer.status, error: body.error }).toEqual({
        who,
        status: may ? 200 : 400,
        error: may ? undefined : "invalid_client",
      });
      // Programs that were built before still read the kind from the token.
      const claims = may ? JSON.parse(Buffer.from(body.access_token.split(".")[1], "base64url").toString()) : {};
      expect({ who, kind: claims.service_account_kind, account: claims.service_account_id }).toEqual({
        who,
        kind,
        account: may ? account : undefined,
      });
    }
  }, 60_000);
});
