// The access of an account from elsewhere, at a bed of the example app: an application that nothing in Cloud names. Its
// grants stand in tables of its own.

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { TransactionSQL } from "bun";
import { Hono } from "hono";
import { z } from "zod";
import oauthRoutes from "../../../apps/cloud/services/oauth/src/oauth";
import * as clients from "../../../apps/cloud/services/oauth/src/service/clients";
import * as refreshTokens from "../../../apps/cloud/services/oauth/src/service/refresh-tokens";
import { inBrowser, passedOn } from "../../../packages/cloud/src/ai/agents/chat-access.test-fixture";
import { createPersonalAgent, deletePersonalAgent } from "../../../packages/cloud/src/ai/agents/personal-agents";
import { createObjectServiceAccountAccessRoutes } from "../../../packages/cloud/src/api/object-service-account-access";
import { createObjectServiceAccountRoutes, objectServiceAccountsPath } from "../../../packages/cloud/src/api/object-service-accounts";
import { appAccess } from "../../../packages/cloud/src/contracts/app-access";
import { type ObjectServiceAccountLevel, objectIdInPath } from "../../../packages/cloud/src/contracts/object-service-accounts";
import type { Principal } from "../../../packages/cloud/src/contracts/shared";
import * as accessEvents from "../../../packages/cloud/src/events/app-access";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import * as connectionState from "../../../packages/cloud/src/runtime/connections";
import { withRequestSql } from "../../../packages/cloud/src/runtime/request-sql";
import { type AuthContext, createAccess } from "../../../packages/cloud/src/server";
import { SIGN_IN_OF_A_PERSON } from "../../../packages/cloud/src/server/in-person";
import { requireAppAccess } from "../../../packages/cloud/src/server/middleware/app-access";
import type { RequestAuthority } from "../../../packages/cloud/src/server/middleware/auth";
import { updateAccess } from "../../../packages/cloud/src/server/services/access";
import { delegateSessionToAccount } from "../../../packages/cloud/src/services/identity";
import { objectServiceAccountType } from "../../../packages/cloud/src/services/object-service-account-grants";
import { ensureManagedServiceAccount } from "../../../packages/cloud/src/services/object-service-accounts";
import { resourceEnded } from "../../../packages/cloud/src/services/resource-end";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import {
  createTestAppSession,
  createTestBrowserSignIn,
  createTestSession,
} from "../../../packages/cloud/src/services/session/session.test-fixture";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { useTestSettings } from "../../../packages/cloud/src/services/settings/settings.test-fixture";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { insertCodeAccount } from "../../../scripts/fixtures/code-account";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";
import { exampleApp, prepareBedAccess, startExampleApp } from "../../fixtures/example-app";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("object_account_access");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

type Level = ObjectServiceAccountLevel;
const LEVELS = ["read", "write", "admin"] as const satisfies readonly Level[];
type Credential = { cookie: string } | { bearer: string } | null;
/** Over HTTP with a credential, or with the authority that Cloud hands to an application for a call it runs itself. */
type Caller = { credential: Credential } | { authority: RequestAuthority };

const example = exampleApp("full");
const bedType = `${example.id}.bed`;
const declared = example.capabilities.types!.bed!.serviceAccounts!;

/** Run inside a request, after the lock on the object or right before the change. A test holds the request there. */
let whileLocked: (() => Promise<unknown>) | undefined;
let beforeWrite: (() => Promise<unknown>) | undefined;
/** What the application was asked about the access of an account. */
let asked: ("read" | "write" | "remove")[] = [];
const held: typeof declared = {
  ...declared,
  authorize: async (...args) => {
    const found = await declared.authorize(...args);
    await whileLocked?.();
    return found;
  },
  grants: {
    read: async (...args) => {
      asked.push("read");
      return declared.grants!.read(...args);
    },
    write: async (...args) => {
      asked.push("write");
      await beforeWrite?.();
      return declared.grants!.write(...args);
    },
    remove: async (...args) => {
      asked.push("remove");
      return declared.grants!.remove(...args);
    },
  },
};
const capabilities = {
  ...example.capabilities,
  types: { ...example.capabilities.types, bed: { ...example.capabilities.types!.bed!, serviceAccounts: held } },
};

const ErrorSchema = z.object({ code: z.string().optional(), message: z.string() }).loose();
const ListSchema = z.object({ items: z.array(z.object({ id: z.string() }).loose()) }).loose();

suiteFor(
  "database",
  "valkey",
  "nats",
)("the access of an account from elsewhere", () => {
  // One manager sends the requests of every test, and the limit counts them by person.
  useTestSettings({ "security.rate_limit_per_second": 1000 });
  let count = 0;
  let manager: string;
  let session: Caller;

  const root = new Hono<AuthContext>();
  const ROUTES = objectServiceAccountsPath({ id: example.id, routes: example.options.routes });
  root.use(
    `/${ROUTES.split("/")[1]}/*`,
    requireAppAccess({ id: example.id, access: appAccess.signedIn() }, async (c) => c.json({ message: "No entry" }, 403)),
  );
  root.route(ROUTES, createObjectServiceAccountRoutes(example.id, capabilities)!);

  const run = (caller: Caller, method: string, path: string, body?: unknown, target = root as Hono<AuthContext>) => {
    const credential = "credential" in caller ? caller.credential : null;
    const request = new Request(`http://cloud.test${path}`, {
      method,
      headers: {
        ...(!credential
          ? {}
          : "bearer" in credential
            ? { authorization: `Bearer ${credential.bearer}` }
            : { cookie: credential.cookie, "sec-fetch-mode": "cors", "sec-fetch-site": "same-origin", origin: "http://cloud.test" }),
        "x-forwarded-for": uniqueCallerAddress(),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return withRequestSql(request, () => target.fetch(request));
  };
  const accessPath = (bedId: string, accountId: string) => `/bed/${objectIdInPath(bedId)}/access/${accountId}`;
  /** A call that Cloud runs itself brings no credential to a route. So its authority stands where the sign-in would put it. */
  const ask = (caller: Caller, method: "GET" | "PUT" | "DELETE", bedId: string, accountId: string, level?: string) => {
    const body = level === undefined ? undefined : { level };
    if ("credential" in caller) return run(caller, method, `${ROUTES}${accessPath(bedId, accountId)}`, body);
    const { actor, accessSubject, credentialKind, scopes, credentialProof } = caller.authority;
    const inside = new Hono<AuthContext>()
      .use(async (c, next) => {
        c.set("actor", actor);
        c.set("accessSubject", accessSubject);
        c.set("credentialKind", credentialKind);
        c.set("credentialScopes", scopes);
        if (credentialProof) c.set("credentialProof", credentialProof);
        await next();
      })
      .route("/bed", createObjectServiceAccountAccessRoutes(objectServiceAccountType(example.id, "bed", held)));
    return run(caller, method, accessPath(bedId, accountId), body, inside);
  };
  /** The level at the object, or the status with the code of the refusal. */
  const outcome = async (answer: Response | Promise<Response>) => {
    const response = await answer;
    const body: unknown = await response.json();
    if (response.ok) return z.strictObject({ level: z.enum(LEVELS).nullable() }).parse(body).level;
    return `${response.status} ${ErrorSchema.parse(body).code ?? ""}`.trim();
  };
  const give = (bedId: string, accountId: string, level: string, caller = session) => outcome(ask(caller, "PUT", bedId, accountId, level));
  const take = (bedId: string, accountId: string, caller = session) => outcome(ask(caller, "DELETE", bedId, accountId));
  const look = (bedId: string, accountId: string, caller = session) => outcome(ask(caller, "GET", bedId, accountId));

  const person = async (admin = false) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`object-access-${++count}`}, 'local', 'user', 'Mia Muster', ${admin}) RETURNING id`;
    return row!.id;
  };
  const inBrowserOf = async (userId: string): Promise<Caller> => ({
    credential: { cookie: `session_token=${await createTestSession(userId)}` },
  });
  const share = async (bedId: string, principal: Principal, permission: Level) => {
    const access = await createAccess({ principal, permission });
    if (!access.ok) throw new Error(access.error.message);
    await sql`INSERT INTO greenhouse_bed_access (app_id, bed_id, access_id) VALUES (${example.id}, ${bedId}, ${access.data.id}::uuid)`;
    return access.data.id;
  };
  const bed = async (id = `bed-${++count}`) => {
    await prepareBedAccess(sql, example.id, [id]);
    await share(id, { type: "user", userId: manager }, "admin");
    return id;
  };
  const group = async (userId: string) => {
    const [row] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider)
      VALUES (${`object-access-${++count}`}, ${`object-access-${count}`}, 'local') RETURNING id`;
    await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${userId}::uuid, ${row!.id}::uuid)`;
    return row!.id;
  };
  const organizationAccount = async () => {
    const made = await serviceAccounts.createStandalone({ name: `Import ${++count}` });
    if (!made.ok) throw new Error(made.error.message);
    return made.data.id;
  };
  const accountOfPerson = async (userId: string, rights: "all of the person" | "its own") => {
    const made = await (rights === "its own"
      ? serviceAccounts.createOwnOfPerson({ name: "Helper", userId })
      : serviceAccounts.createUserDelegated({ name: "Laptop", delegatedUserId: userId }));
    if (!made.ok) throw new Error(made.error.message);
    return made.data.id;
  };
  /** As an application does it that says on what such access rests and who asks. Only the person of the account can. */
  const addOwnAccount = async (bedId: string, accountId: string, userId: string) => {
    const entries = await sql<{ id: string }[]>`SELECT access_id AS id FROM greenhouse_bed_access
      WHERE app_id = ${example.id} AND bed_id = ${bedId}`;
    const given = await createAccess({
      principal: { type: "service_account", serviceAccountId: accountId },
      permission: "read",
      resourceAccess: { own: entries.map((entry) => entry.id), inherited: null },
      requestedBy: { type: "user", userId },
    });
    if (given.ok)
      await sql`INSERT INTO greenhouse_bed_access (app_id, bed_id, access_id) VALUES (${example.id}, ${bedId}, ${given.data.id}::uuid)`;
    return given;
  };
  const accountOfBed = async (bedId: string) => {
    const response = await run(session, "POST", `${ROUTES}/bed/${bedId}`, { name: `Sensor ${++count}`, level: "read", key: null });
    return z.object({ account: z.object({ id: z.string() }) }).parse(await response.json()).account.id;
  };
  /** What this application's process would do. Every refusal of another application's object depends on this identity. */
  const asExampleApp = async <T>(work: () => Promise<T>): Promise<T> => {
    const own = connectionState.connections();
    const spy = spyOn(connectionState, "connections").mockReturnValue({ ...own, appId: example.id });
    try {
      return await work();
    } finally {
      spy.mockRestore();
    }
  };
  const endBed = async (tx: TransactionSQL, id: string) => {
    await tx`SELECT 1 FROM greenhouse_beds WHERE app_id = ${example.id} AND id = ${id} FOR UPDATE`;
    await resourceEnded(tx, { type: bedType, id });
    await tx`DELETE FROM auth.access a USING greenhouse_bed_access b WHERE b.access_id = a.id AND b.app_id = ${example.id} AND b.bed_id = ${id}`;
    await tx`DELETE FROM greenhouse_beds WHERE app_id = ${example.id} AND id = ${id}`;
  };
  /** Every grant of this account anywhere, also one that no object shows any more. */
  const grantsOf = async (accountId: string) =>
    (await sql<{ permission: string }[]>`SELECT permission FROM auth.access WHERE service_account_id = ${accountId}::uuid`).map(
      (row) => row.permission,
    );
  const historyOf = (accountId: string) => sql<
    { action: string; person: string; label: string | null; metadata: Record<string, unknown> }[]
  >`SELECT action, actor_user_id AS person, target_label AS label, metadata FROM audit.events
    WHERE target_id = ${accountId} AND action LIKE 'service_account.access.%' AND outcome = 'allowed' ORDER BY created_at, id`;

  let signals: ReturnType<typeof spyOn<typeof accessEvents, "wakeIdentityAccessChanged">>;
  /** Holds a transaction or a request until the test resolves it. A test that fails before lets go too. */
  const gates = new Set<() => void>();
  const gate = () => {
    const open = Promise.withResolvers<void>();
    gates.add(open.resolve);
    return open;
  };
  beforeEach(() => {
    signals = spyOn(accessEvents, "wakeIdentityAccessChanged");
  });
  afterEach(() => {
    signals.mockRestore();
    whileLocked = undefined;
    beforeWrite = undefined;
    asked = [];
    for (const open of gates) open();
    gates.clear();
  });
  beforeAll(async () => {
    await prepareBedAccess(sql, example.id, []);
    manager = await person();
    session = await inBrowserOf(manager);
  });

  describe("who may do it", () => {
    /** Each way needs a person who manages the bed. A new kind of sign-in has no row here, so this does not compile. */
    const signInOf: Record<keyof typeof SIGN_IN_OF_A_PERSON, () => Promise<Caller>> = {
      session: () => inBrowserOf(manager),
      mobile: async () => ({ credential: { cookie: `pwa_session=${(await createTestAppSession(manager)).token}` } }),
      oauth: async () => {
        const client = await clients.getByClientId({ clientId: "cloud-cli" });
        const refresh = await refreshTokens.reserve({
          userId: manager,
          authEpoch: 0,
          client: client!,
          scopes: ["openid", "read", "write", "admin"],
          expiresAt: new Date(Date.now() + 3_600_000),
        });
        await sql`UPDATE oauth.refresh_token_families SET status = 'active' WHERE id = ${refresh.familyId}::uuid`;
        const answer = await oauthRoutes.request("/oauth/token", {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": uniqueCallerAddress() },
          body: new URLSearchParams({ grant_type: "refresh_token", client_id: "cloud-cli", refresh_token: refresh.refreshToken }),
        });
        return { credential: { bearer: z.object({ access_token: z.string() }).parse(await answer.json()).access_token } };
      },
      api_key: async () => ({ credential: { bearer: (await personalKey(manager)).token } }),
    };
    const personalKey = async (userId: string) => {
      const user = await loadCurrentUser({ userId });
      const made = await serviceAccountCredentials.createUserApiToken({
        user: user!,
        browserSignIn: await createTestBrowserSignIn(userId),
        name: "Laptop",
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      });
      if (!made.ok) throw new Error(made.error.message);
      return { token: made.data.token, accountId: made.data.credential.serviceAccountId };
    };
    const everyRequest = async (caller: Caller, bedId: string, accountId: string) => [
      await look(bedId, accountId, caller),
      await give(bedId, accountId, "write", caller),
      await take(bedId, accountId, caller),
    ];
    const MANAGES = ["read", "write", null];
    const three = (answer: string) => [answer, answer, answer];

    test("every kind of sign-in has an answer", () => {
      expect(Object.keys(signInOf).sort()).toEqual(Object.keys(SIGN_IN_OF_A_PERSON).sort());
    });

    test.each(Object.keys(signInOf) as (keyof typeof signInOf)[])("a person who manages the bed, signed in with %s", async (kind) => {
      const [bedId, accountId] = [await bed(), await organizationAccount()];
      await share(bedId, { type: "service_account", serviceAccountId: accountId }, "read");
      const caller = await signInOf[kind]();
      expect(await everyRequest(caller, bedId, accountId)).toEqual(SIGN_IN_OF_A_PERSON[kind] ? MANAGES : three("403 ONLY_IN_PERSON"));
      expect(await grantsOf(accountId)).toEqual(SIGN_IN_OF_A_PERSON[kind] ? [] : ["read"]);
      // Whoever may not see the bed learns nothing, also not that a program may not do it.
      const hidden = `hidden-${++count}`;
      await prepareBedAccess(sql, example.id, [hidden]);
      expect(await everyRequest(caller, hidden, accountId)).toEqual(three("404 NOT_FOUND"));
    });

    test("the refusal for a program says who does it and where", async () => {
      const [bedId, accountId] = [await bed(), await organizationAccount()];
      const answer = await ask(await signInOf.api_key(), "PUT", bedId, accountId, "read");
      const { message } = ErrorSchema.parse(await answer.json());
      expect(message).toContain("Only a person");
      expect(message).toContain("in the browser or in the mobile app");
    });

    const others: Record<string, { caller: (bedId: string) => Promise<Caller>; answers: (string | null)[] }> = {
      "somebody with Manage through a group": {
        caller: async (bedId) => {
          const userId = await person();
          await share(bedId, { type: "group", groupId: await group(userId) }, "admin");
          return inBrowserOf(userId);
        },
        answers: MANAGES,
      },
      "somebody with Manage because everyone who is signed in has it": {
        caller: async (bedId) => {
          await share(bedId, { type: "authenticated" }, "admin");
          return inBrowserOf(await person());
        },
        answers: MANAGES,
      },
      "somebody with Edit": {
        caller: async (bedId) => {
          const userId = await person();
          await share(bedId, { type: "user", userId }, "write");
          return inBrowserOf(userId);
        },
        answers: three("403 FORBIDDEN"),
      },
      "somebody with Use": {
        caller: async (bedId) => {
          const userId = await person();
          await share(bedId, { type: "user", userId }, "read");
          return inBrowserOf(userId);
        },
        answers: three("403 FORBIDDEN"),
      },
      "a stranger": { caller: async () => inBrowserOf(await person()), answers: three("404 NOT_FOUND") },
      "an administrator of Cloud without a share": {
        caller: async () => inBrowserOf(await person(true)),
        answers: three("404 NOT_FOUND"),
      },
      "nobody signed in": { caller: async () => ({ credential: null }), answers: three("401") },
      "a service account with Manage": {
        caller: async (bedId) => {
          const serviceAccountId = await organizationAccount();
          await share(bedId, { type: "service_account", serviceAccountId }, "admin");
          const key = await serviceAccountCredentials.createApiToken({ serviceAccountId, name: "Key", scopes: null });
          if (!key.ok) throw new Error(key.error.message);
          return { credential: { bearer: key.data.token } };
        },
        answers: three("403 ONLY_IN_PERSON"),
      },
      "the personal agent of somebody who manages, beside their session": {
        caller: async () => {
          const account = await serviceAccounts.get({ id: (await personalKey(manager)).accountId });
          if (!account) throw new Error("The account is missing");
          return { authority: delegateSessionToAccount(await inBrowser(manager), account) };
        },
        answers: three("403 ONLY_IN_PERSON"),
      },
      "a call of somebody who manages that another application passed on": {
        caller: async () => ({ authority: await passedOn(await inBrowser(manager)) }),
        answers: three("403 ONLY_IN_PERSON"),
      },
      // The counterpart: the same way into the routes, and the person themselves.
      "somebody who manages, with the authority of their session": {
        caller: async () => ({ authority: await inBrowser(manager) }),
        answers: MANAGES,
      },
    };
    test.each(Object.keys(others))("%s", async (name) => {
      const { caller, answers } = others[name]!;
      const [bedId, accountId] = [await bed(), await organizationAccount()];
      await share(bedId, { type: "service_account", serviceAccountId: accountId }, "read");
      expect(await everyRequest(await caller(bedId), bedId, accountId)).toEqual(answers);
      expect(await grantsOf(accountId)).toEqual(answers === MANAGES ? [] : ["read"]);
      expect(await historyOf(accountId)).toHaveLength(answers === MANAGES ? 2 : 0);
      expect(signals).toHaveBeenCalledTimes(answers === MANAGES ? 2 : 0);
    });

    test("a hidden bed and one that does not exist answer the same, whatever account somebody names", async () => {
      const bedId = await bed();
      const stranger = await inBrowserOf(await person());
      const textOf = async (id: string, accountId: string) => {
        const answers = [
          ask(stranger, "GET", id, accountId),
          ask(stranger, "PUT", id, accountId, "admin"),
          ask(stranger, "DELETE", id, accountId),
        ];
        return Promise.all(answers.map(async (answer) => [(await answer).status, await (await answer).text()]));
      };
      const accounts = [await organizationAccount(), await accountOfBed(bedId), crypto.randomUUID()];
      const seen = new Set<string>();
      for (const id of [bedId, "not-there"]) for (const accountId of accounts) seen.add(JSON.stringify(await textOf(id, accountId)));
      expect(seen.size).toBe(1);
      expect([...seen][0]).toContain("[404,");
    });
  });

  describe("which account", () => {
    const NOT_AVAILABLE = "403 ACCOUNT_NOT_AVAILABLE";
    const all = (answer: string) => ({ read: answer, write: answer, admin: answer });
    const upTo = (admin: string) => ({ read: "read", write: "write", admin });
    const foreign = async () => accountOfBed(await bed());
    const personalAgent = async (userId: string) => {
      const agent = await createPersonalAgent({ userId, name: "Helper" });
      if (!agent.ok) throw new Error(agent.error.message);
      return agent.data;
    };
    const withStatus = async (status: string) => {
      const id = await organizationAccount();
      await sql`UPDATE auth.service_accounts SET status = ${status} WHERE id = ${id}::uuid`;
      return id;
    };
    const rows: Record<string, { account: (bedId: string) => Promise<string>; answers: Record<Level, string> }> = {
      "an account of the organization": { account: organizationAccount, answers: upTo("admin") },
      "an account of another object": { account: foreign, answers: upTo("403 ACCOUNT_MANAGES_ONLY_ITS_OBJECT") },
      "the account of a Code": {
        account: async () => (await insertCodeAccount(`${bedType}:${await bed()}`, { title: "Secret plan" })).id,
        answers: upTo("400 SERVICE_ACCOUNT_CANNOT_MANAGE"),
      },
      "the account of an app": {
        account: async () => (await insertCodeAccount(`app:object-access-${++count}`)).id,
        answers: upTo("400 SERVICE_ACCOUNT_CANNOT_MANAGE"),
      },
      "an account that an application looks after": {
        account: async () => {
          const owner = { type: bedType, id: await bed() };
          const kept = await asExampleApp(() =>
            ensureManagedServiceAccount({ owner, for: { type: `${example.id}.rule`, id: "1" }, name: "Rule" }),
          );
          if (!kept.ok) throw new Error(kept.error.message);
          return kept.data.id;
        },
        answers: upTo("400 SERVICE_ACCOUNT_CANNOT_MANAGE"),
      },
      "an account of the person who asks, with all their rights": {
        account: () => accountOfPerson(manager, "all of the person"),
        answers: all("400 SERVICE_ACCOUNT_USES_OWNER_RIGHTS"),
      },
      // Such a grant rests on what the person may do, and an application cannot say that here yet.
      "an account of the person who asks, with rights of its own": {
        account: () => accountOfPerson(manager, "its own"),
        answers: { read: NOT_AVAILABLE, write: NOT_AVAILABLE, admin: "400 BAD_INPUT" },
      },
      "an account of another person, with all their rights": {
        account: async () => accountOfPerson(await person(), "all of the person"),
        answers: all(NOT_AVAILABLE),
      },
      "an account of another person, with rights of its own": {
        account: async () => accountOfPerson(await person(), "its own"),
        answers: all(NOT_AVAILABLE),
      },
      "the account of the personal agent of another person": {
        account: async () => (await personalAgent(await person())).accountId,
        answers: all(NOT_AVAILABLE),
      },
      "the account of a deleted personal agent of another person": {
        account: async () => {
          const userId = await person();
          await personalAgent(userId);
          const { accountId, shortId } = await personalAgent(userId);
          expect((await deletePersonalAgent({ userId, shortId })).ok).toBe(true);
          return accountId;
        },
        answers: all(NOT_AVAILABLE),
      },
      "a disabled account": { account: () => withStatus("disabled"), answers: all("400 SERVICE_ACCOUNT_NOT_ACTIVE") },
      "an account that waits for its application": {
        account: async () => {
          const id = await foreign();
          await sql`UPDATE auth.service_accounts SET awaits_app = true, status = 'waiting' WHERE id = ${id}::uuid`;
          return id;
        },
        answers: all("400 SERVICE_ACCOUNT_WAITING"),
      },
      "an account that has ended": {
        account: async () => {
          const id = await organizationAccount();
          await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
          return id;
        },
        answers: all(NOT_AVAILABLE),
      },
      "an account of another person that has ended": {
        account: async () => {
          const id = await accountOfPerson(await person(), "its own");
          await sql`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`;
          return id;
        },
        answers: all(NOT_AVAILABLE),
      },
      "an account whose object has ended": {
        account: async () => {
          const id = await bed();
          const account = await insertCodeAccount(`${bedType}:${id}`);
          await asExampleApp(() => sql.begin((tx) => endBed(tx, id)));
          return account.id;
        },
        answers: all("400 SERVICE_ACCOUNT_OBJECT_ENDED"),
      },
      "an account of this object": { account: accountOfBed, answers: all("400 SERVICE_ACCOUNT_OF_THIS_OBJECT") },
      "an unknown id": { account: async () => crypto.randomUUID(), answers: all(NOT_AVAILABLE) },
    };
    test.each(Object.keys(rows))("%s", async (name) => {
      const { account, answers } = rows[name]!;
      const bedId = await bed();
      const accountId = await account(bedId);
      const before = await grantsOf(accountId);
      for (const level of LEVELS) {
        expect({ level, answer: await give(bedId, accountId, level) }).toEqual({ level, answer: answers[level] });
        if (answers[level] !== level) continue;
        expect(await look(bedId, accountId)).toBe(level);
        expect(await take(bedId, accountId)).toBeNull();
      }
      expect(await grantsOf(accountId)).toEqual(before);
    });

    type Everything = Record<"look" | Level | "take", string | null>;
    /** Of the person who asks: what the route says to each request, in this order. */
    const ofPerson: Record<
      string,
      { rights: Parameters<typeof accountOfPerson>[1]; status: "active" | "disabled"; has: Level | null; own: Everything }
    > = {
      "with all rights of the person": {
        rights: "all of the person",
        status: "active",
        has: null,
        own: { look: null, ...all("400 SERVICE_ACCOUNT_USES_OWNER_RIGHTS"), take: null },
      },
      "with all rights of the person, disabled": {
        rights: "all of the person",
        status: "disabled",
        has: null,
        own: { look: null, ...all("400 SERVICE_ACCOUNT_USES_OWNER_RIGHTS"), take: null },
      },
      "with rights of its own": {
        rights: "its own",
        status: "active",
        has: null,
        own: { look: null, read: NOT_AVAILABLE, write: NOT_AVAILABLE, admin: "400 BAD_INPUT", take: null },
      },
      "with rights of its own, disabled": {
        rights: "its own",
        status: "disabled",
        has: null,
        own: { look: null, ...all("400 SERVICE_ACCOUNT_NOT_ACTIVE"), take: null },
      },
      "with access already": {
        rights: "its own",
        status: "active",
        has: "read",
        own: { look: "read", read: "read", write: "write", admin: "400 BAD_INPUT", take: null },
      },
      "with access already, disabled": {
        rights: "its own",
        status: "disabled",
        has: "read",
        own: { look: "read", ...all("400 SERVICE_ACCOUNT_NOT_ACTIVE"), take: null },
      },
    };
    const everything = async (bedId: string, accountId: string): Promise<Everything> => ({
      look: await look(bedId, accountId),
      read: await give(bedId, accountId, "read"),
      write: await give(bedId, accountId, "write"),
      admin: await give(bedId, accountId, "admin"),
      take: await take(bedId, accountId),
    });
    describe.each(Object.keys(ofPerson))("an account of a person %s", (name) => {
      const { rights, status, has, own } = ofPerson[name]!;
      const accountOf = async (bedId: string, userId: string) => {
        const accountId = await accountOfPerson(userId, rights);
        if (has) expect((await addOwnAccount(bedId, accountId, userId)).ok).toBe(true);
        await sql`UPDATE auth.service_accounts SET status = ${status} WHERE id = ${accountId}::uuid`;
        return accountId;
      };

      test("of the person who asks: the route says the reason", async () => {
        const bedId = await bed();
        const accountId = await accountOf(bedId, manager);
        expect(await everything(bedId, accountId)).toEqual(own);
        expect(await grantsOf(accountId)).toEqual([]);
      });

      test("of another person: one answer, and only access that is there can be taken away", async () => {
        const [bedId, owner] = [await bed(), await person()];
        await share(bedId, { type: "user", userId: owner }, "admin");
        const accountId = await accountOf(bedId, owner);
        const refused = { look: NOT_AVAILABLE, ...all(NOT_AVAILABLE) };
        expect(await everything(bedId, accountId)).toEqual({ ...refused, take: has ? null : NOT_AVAILABLE });
        expect(await grantsOf(accountId)).toEqual([]);
        // The entry holds no name of it, and the same request again finds nothing to take away.
        const taken = has ? [{ label: null, metadata: { previousLevel: has, level: null } }] : [];
        expect(await historyOf(accountId)).toMatchObject(taken);
        expect(await take(bedId, accountId)).toBe(NOT_AVAILABLE);
        expect(await historyOf(accountId)).toHaveLength(taken.length);
      });
    });

    const requests = [["GET"], ["PUT", "read"], ["PUT", "write"], ["PUT", "admin"], ["DELETE"]] as const;
    /** The whole answers, and what the application heard meanwhile. */
    const wholeAnswers = async (bedId: string, accountId: string) => {
      const seen: { request: string; status: number; text: string; asked: typeof asked }[] = [];
      for (const [method, level] of requests) {
        asked = [];
        const answer = await ask(session, method, bedId, accountId, level);
        seen.push({ request: `${method} ${level ?? ""}`, status: answer.status, text: await answer.text(), asked });
      }
      return seen;
    };
    /** Everything that the audit log keeps about these requests, except when they came and the ID of the account. */
    const entriesOf = async (accountId: string) =>
      (
        await sql<{ entry: unknown }[]>`SELECT to_jsonb(event) - ARRAY['id', 'created_at', 'request_id', 'target_id'] AS entry
          FROM audit.events event WHERE target_id = ${accountId} AND action LIKE 'service_account.access.%' ORDER BY id`
      ).map((row) => row.entry);
    const lockOut: Record<string, (userId: string) => Promise<unknown>> = {
      locked: (userId) => sql`UPDATE auth.users SET status = 'locked' WHERE id = ${userId}::uuid`,
      expired: (userId) => sql`UPDATE auth.users SET account_expires = '2020-01-01T00:00:00Z' WHERE id = ${userId}::uuid`,
    };

    test("no answer tells an account of another person from one that has ended or an unknown id", async () => {
      const bedId = await bed();
      const expected = await wholeAnswers(bedId, crypto.randomUUID());
      // The application is asked only for the level that somebody wants to take away.
      expect(expected.map((answer) => answer.asked)).toEqual([[], [], [], [], ["read"]]);

      const alike = Object.entries(rows).filter(([, { answers }]) => LEVELS.every((level) => answers[level] === NOT_AVAILABLE));
      expect(alike).toHaveLength(7);
      for (const [name, { account }] of alike) {
        const accountId = await account(bedId);
        expect({ name, answers: await wholeAnswers(bedId, accountId) }).toEqual({ name, answers: expected });
        await sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${accountId}::uuid`;
        expect({ name, disabled: await wholeAnswers(bedId, accountId) }).toEqual({ name, disabled: expected });
        // Somebody changes or deletes the account at this moment.
        await sql.begin(async (tx) => {
          await tx`SELECT 1 FROM auth.service_accounts WHERE id = ${accountId}::uuid FOR UPDATE`;
          expect({ name, held: await wholeAnswers(bedId, accountId) }).toEqual({ name, held: expected });
        });
      }
    });

    test("neither do they, nor the audit log, when the person of the account is locked or expired", async () => {
      const bedId = await bed();
      const unknown = crypto.randomUUID();
      const expected = { answers: await wholeAnswers(bedId, unknown), entries: await entriesOf(unknown) };
      // Each request that wanted to change something and was refused.
      expect(expected.entries).toHaveLength(4);
      for (const state of ["active", ...Object.keys(lockOut)])
        for (const make of [
          (userId: string) => accountOfPerson(userId, "all of the person"),
          (userId: string) => accountOfPerson(userId, "its own"),
          async (userId: string) => (await personalAgent(userId)).accountId,
        ]) {
          const owner = await person();
          const accountId = await make(owner);
          await lockOut[state]?.(owner);
          const seen = { answers: await wholeAnswers(bedId, accountId), entries: await entriesOf(accountId) };
          expect({ state, ...seen }).toEqual({ state, ...expected });
        }
    });

    test.each(Object.keys(lockOut))("access of an account whose person is %s can only be taken away", async (state) => {
      const [bedId, owner] = [await bed(), await person()];
      await share(bedId, { type: "user", userId: owner }, "admin");
      const accountId = await accountOfPerson(owner, "its own");
      expect((await addOwnAccount(bedId, accountId, owner)).ok).toBe(true);
      await lockOut[state]!(owner);
      expect(await look(bedId, accountId)).toBe(NOT_AVAILABLE);
      for (const level of LEVELS) expect(await give(bedId, accountId, level)).toBe(NOT_AVAILABLE);
      expect(await grantsOf(accountId)).toEqual(["read"]);
      expect(await take(bedId, accountId)).toBeNull();
      expect(await grantsOf(accountId)).toEqual([]);
      expect(await historyOf(accountId)).toHaveLength(1);
    });

    test("access from before, of the personal key of another person, can only be taken away", async () => {
      const bedId = await bed();
      const accountId = await accountOfPerson(await person(), "all of the person");
      // Nobody can give it any more, but an entry from an older version of Cloud can be there.
      const [entry] = await sql<{ id: string }[]>`INSERT INTO auth.access (service_account_id, permission)
        VALUES (${accountId}::uuid, 'write') RETURNING id`;
      await sql`INSERT INTO greenhouse_bed_access (app_id, bed_id, access_id) VALUES (${example.id}, ${bedId}, ${entry!.id}::uuid)`;
      expect(await look(bedId, accountId)).toBe(NOT_AVAILABLE);
      expect(await give(bedId, accountId, "read")).toBe(NOT_AVAILABLE);
      expect(await grantsOf(accountId)).toEqual(["write"]);
      expect(await take(bedId, accountId)).toBeNull();
      expect(await grantsOf(accountId)).toEqual([]);
    });

    test("while somebody changes the account of another person, its access stays, and can be taken away right after", async () => {
      const [bedId, owner] = [await bed(), await person()];
      await share(bedId, { type: "user", userId: owner }, "admin");
      const accountId = await accountOfPerson(owner, "its own");
      expect((await addOwnAccount(bedId, accountId, owner)).ok).toBe(true);
      await sql.begin(async (tx) => {
        await tx`SELECT 1 FROM auth.service_accounts WHERE id = ${accountId}::uuid FOR UPDATE`;
        // The manager sees this access in the dialogs, so this answer says nothing new: try again.
        expect(await take(bedId, accountId)).toMatch(/^409/);
      });
      expect(await grantsOf(accountId)).toEqual(["read"]);
      expect(await historyOf(accountId)).toEqual([]);
      expect(await take(bedId, accountId)).toBeNull();
      expect(await grantsOf(accountId)).toEqual([]);
    });

    test("an account of a person with rights of its own that has access already can be changed and removed", async () => {
      const bedId = await bed();
      const accountId = await accountOfPerson(manager, "its own");
      expect(await addOwnAccount(bedId, accountId, await person())).toMatchObject({
        ok: false,
        error: { code: "ACCOUNT_NOT_AVAILABLE", status: 403 },
      });
      expect((await addOwnAccount(bedId, accountId, manager)).ok).toBe(true);

      expect(await look(bedId, accountId)).toBe("read");
      expect(await give(bedId, accountId, "write")).toBe("write");
      expect(await give(bedId, accountId, "admin")).toBe("400 BAD_INPUT");
      expect(await look(bedId, accountId)).toBe("write");
      expect(await take(bedId, accountId)).toBeNull();
      expect(await give(bedId, accountId, "read")).toBe(NOT_AVAILABLE);
      expect(await grantsOf(accountId)).toEqual([]);
      // The entry holds no name of it: that goes with the person.
      expect((await historyOf(accountId)).map(({ label, metadata }) => [label, metadata.previousLevel, metadata.level])).toEqual([
        [null, "read", "write"],
        [null, "write", null],
      ]);
    });

    test("a refusal names the kind of the account, never its name, owner or object", async () => {
      const bedId = await bed();
      for (const [name, { account, answers }] of Object.entries(rows)) {
        const accountId = await account(bedId);
        const [facts] = await sql<{ name: string; object: string | null; owner: string | null }[]>`
          SELECT name, owned_by_id AS object, owned_by_user_id AS owner FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
        for (const level of LEVELS.filter((level) => answers[level] !== level)) {
          const text = await (await ask(session, "PUT", bedId, accountId, level)).text();
          for (const secret of [facts?.name, facts?.object, facts?.owner, "Secret plan", "Mia Muster", accountId])
            if (secret) expect({ name, leaks: text.includes(secret) }).toEqual({ name, leaks: false });
        }
      }
    });

    test("an account that Cloud looks after hears which levels are left", async () => {
      const bedId = await bed();
      const { id } = await insertCodeAccount(`${bedType}:${await bed()}`);
      const answer = await ask(session, "PUT", bedId, id, "admin");
      expect(ErrorSchema.parse(await answer.json()).message).toContain("It can get: read, write.");

      const onlyManage = objectServiceAccountType(example.id, "bed", { ...held, levels: ["admin"] });
      const inside = new Hono<AuthContext>()
        .use(async (c, next) => {
          const { actor, accessSubject, credentialKind, credentialProof } = await inBrowser(manager);
          c.set("actor", actor);
          c.set("accessSubject", accessSubject);
          c.set("credentialKind", credentialKind);
          c.set("credentialProof", credentialProof);
          await next();
        })
        .route("/bed", createObjectServiceAccountAccessRoutes(onlyManage));
      const nothing = await run(session, "PUT", accessPath(bedId, id), { level: "admin" }, inside);
      expect(nothing.status).toBe(400);
      expect(ErrorSchema.parse(await nothing.json()).message).toContain("This object offers no other level");
    });

    test("access that is there can always be taken away, also from an account that could not get it", async () => {
      for (const status of ["disabled", "active"]) {
        const [bedId, accountId] = [await bed(), await organizationAccount()];
        expect(await give(bedId, accountId, "write")).toBe("write");
        await sql`UPDATE auth.service_accounts SET status = ${status} WHERE id = ${accountId}::uuid`;
        expect([await look(bedId, accountId), await take(bedId, accountId), await grantsOf(accountId)]).toEqual(["write", null, []]);
      }
    });
  });

  test("give, raise, lower and remove, each twice: one entry in the history and one signal for each change", async () => {
    const [bedId, accountId] = [await bed(), await organizationAccount()];
    const [other] = [await bed()];
    const [{ name }] = await sql<[{ name: string }]>`SELECT name FROM auth.service_accounts WHERE id = ${accountId}::uuid`;
    const listed = async () => ListSchema.parse(await (await run(session, "GET", `${ROUTES}/bed/${bedId}`)).json()).items;
    const own = await accountOfBed(bedId);
    const section = await listed();
    expect(section.map((account) => account.id)).toEqual([own]);
    signals.mockClear();

    let changes = 0;
    let previousLevel: string | null = null;
    for (const level of ["read", "admin", "write", null] as const) {
      changes += 1;
      const entry = { appId: example.id, resourceType: "bed", resourceId: bedId, level, previousLevel };
      for (const caller of [session, await inBrowserOf(manager)]) {
        expect(level ? await give(bedId, accountId, level, caller) : await take(bedId, accountId, caller)).toBe(level);
        expect(await look(bedId, accountId)).toBe(level);
        const history = await historyOf(accountId);
        expect(history).toHaveLength(changes);
        expect(history.at(-1)).toMatchObject({
          action: level ? "service_account.access.set" : "service_account.access.remove",
          person: manager,
          label: name,
          metadata: entry,
        });
        expect(signals).toHaveBeenCalledTimes(changes);
        // An account from elsewhere is no account of the bed, so the section shows what it showed before.
        expect(await listed()).toEqual(section);
      }
      previousLevel = level;
    }
    expect(await look(other, accountId)).toBeNull();
  });

  test("the history never keeps the title of the object that a Code belongs to, nor the name of a person's account", async () => {
    const bedId = await bed();
    const { id } = await insertCodeAccount(`${bedType}:${await bed()}`, { title: "Secret plan" });
    expect(await give(bedId, id, "read")).toBe("read");
    const [entry] = await historyOf(id);
    expect(JSON.stringify(entry)).not.toContain("Secret plan");
    expect(entry?.label ?? "").not.toContain("code:");
  });

  test("an id of a bed or an account reaches exactly its own access", async () => {
    const accountId = await organizationAccount();
    const plain = await bed();
    for (const id of ["a/b", "a%2Fb", "../bed", "a/..", `${plain}/access/${accountId}`, "100%", "access"]) {
      await bed(id);
      expect({ id, given: await give(id, accountId, "read") }).toEqual({ id, given: "read" });
      const [row] = await sql<{ beds: string[] }[]>`SELECT array_agg(b.bed_id) AS beds FROM greenhouse_bed_access b
        JOIN auth.access a ON a.id = b.access_id WHERE a.service_account_id = ${accountId}::uuid`;
      expect(row?.beds).toEqual([id]);
      expect(await take(id, accountId)).toBeNull();
    }
    // An address drops such a part, so it can never stand for a bed.
    expect(() => accessPath("..", accountId)).toThrow("cannot have service accounts");
    expect((await run(session, "PUT", `${ROUTES}/bed/%2E%2E/access/${accountId}`, { level: "read" })).status).toBe(404);
    expect((await run(session, "PUT", `${ROUTES}/bed/${plain}/access/%2E%2E/${accountId}`, { level: "read" })).status).toBe(404);
    expect(await grantsOf(accountId)).toEqual([]);
    // Another spelling is another bed.
    const lower = await bed("bed-lower");
    expect(await give(lower.toUpperCase(), accountId, "read")).toBe("404 NOT_FOUND");
    // The id of an account is a uuid, and capitals mean the same one.
    expect(await give(plain, accountId.toUpperCase(), "read")).toBe("read");
    expect(await give(plain, accountId, "read")).toBe("read");
    expect(await historyOf(accountId)).toHaveLength(2 * 7 + 1);
    expect(await look(plain, "not-an-id")).toMatch(/^400/);
    expect(await give(plain, accountId, "owner")).toMatch(/^400/);
    expect((await run(session, "PUT", `${ROUTES}${accessPath(plain, accountId)}`, { level: "read", object: "other" })).status).toBe(400);
  });

  describe("at the same moment", () => {
    /** Until some transaction of this database waits for a lock: `running` then stands exactly where the test wants it. */
    const untilItWaits = async (running: Promise<unknown>) => {
      let ended: { with: unknown } | undefined;
      const end = (value: unknown) => {
        ended = { with: value };
      };
      running.then(end, end);
      for (;;) {
        const [row] = await sql<{ waiting: number }[]>`SELECT count(*)::int AS waiting FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`;
        if (row!.waiting > 0) return;
        if (ended) throw new Error(`Nobody waits for a lock: ${String(ended.with)}`);
        await Bun.sleep(5);
      }
    };
    /** The request gets the account and the object and stops right before it writes. Then `other` starts and has to wait. */
    const requestFirst = async <T>(request: () => Promise<string | null>, other: () => Promise<T>) => {
      const reached = Promise.withResolvers<void>();
      const go = gate();
      beforeWrite = async () => {
        beforeWrite = undefined;
        reached.resolve();
        await go.promise;
      };
      const asked = request();
      await Promise.race([reached.promise, asked.then((answer) => Promise.reject(new Error(`Too early: ${answer}`)))]);
      const second = other();
      await untilItWaits(second);
      go.resolve();
      return [await asked, await second] as const;
    };
    /** `other` has written and not committed. Then the request starts, and `other` commits once the request waits or has its answer. */
    const requestSecond = async (other: (tx: TransactionSQL) => Promise<unknown>, request: () => Promise<string | null>) => {
      const reached = Promise.withResolvers<void>();
      const go = gate();
      const first = sql.begin(async (tx) => {
        await other(tx);
        reached.resolve();
        await go.promise;
      });
      await Promise.race([reached.promise, first]);
      const asked = request();
      await Promise.race([untilItWaits(asked).catch(() => {}), asked]);
      go.resolve();
      await first;
      return asked;
    };

    const setup = async () => {
      const [bedId, accountId] = [await bed(), await organizationAccount()];
      return { bedId, accountId };
    };

    describe.each(["directly", "through a group", "because the person is locked out"])("somebody loses Manage %s", (how) => {
      const losing = async () => {
        const { bedId, accountId } = await setup();
        const userId = await person();
        const groupId = await group(userId);
        const direct = how !== "through a group";
        const accessId = await share(bedId, direct ? { type: "user", userId } : { type: "group", groupId }, "admin");
        if (!direct) await share(bedId, { type: "user", userId }, "read");
        const lose = async (tx: TransactionSQL) => {
          if (how === "directly") {
            // As the access dialog of an application does it: the object first.
            await tx`SELECT 1 FROM greenhouse_beds WHERE app_id = ${example.id} AND id = ${bedId} FOR UPDATE`;
            await updateAccess({ id: accessId, permission: "read" }, tx);
          } else if (how === "through a group") await tx`DELETE FROM auth.user_groups_v2 WHERE user_id = ${userId}::uuid`;
          else await tx`UPDATE auth.users SET account_expires = '2020-01-01T00:00:00Z' WHERE id = ${userId}::uuid`;
        };
        return { bedId, accountId, lose, caller: await inBrowserOf(userId) };
      };

      test("after the change: it was allowed and stays", async () => {
        const { bedId, accountId, lose, caller } = await losing();
        const [given] = await requestFirst(
          () => give(bedId, accountId, "write", caller),
          () => sql.begin(lose),
        );
        expect(given).toBe("write");
        expect(await grantsOf(accountId)).toEqual(["write"]);
        expect(await give(bedId, accountId, "read", caller)).toMatch(/^40[13]/);
      });

      test("before the change: it is refused, and nothing is given", async () => {
        const { bedId, accountId, lose, caller } = await losing();
        // A row that is held is a retry at once; a table or the object is waited for.
        expect(await requestSecond(lose, () => give(bedId, accountId, "write", caller))).toMatch(/^40[139]/);
        expect(await give(bedId, accountId, "write", caller)).toMatch(/^40[13]/);
        expect(await grantsOf(accountId)).toEqual([]);
        expect(await historyOf(accountId)).toEqual([]);
      });
    });

    const accountChanges: Record<
      string,
      { change: (tx: TransactionSQL, id: string) => Promise<unknown>; atOnce: string; then: string; left: string[] }
    > = {
      "is disabled": {
        change: (tx, id) => tx`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${id}::uuid`,
        // The row is held, so the answer comes at once and says to try again.
        atOnce: "409",
        then: "400 SERVICE_ACCOUNT_NOT_ACTIVE",
        left: ["write"],
      },
      ends: {
        change: (tx, id) => tx`DELETE FROM auth.service_accounts WHERE id = ${id}::uuid`,
        // Its groups go with it, and the request waits for these.
        atOnce: "403 ACCOUNT_NOT_AVAILABLE",
        then: "403 ACCOUNT_NOT_AVAILABLE",
        left: [],
      },
    };
    describe.each(Object.keys(accountChanges))("an account %s", (name) => {
      const { change, atOnce, then, left } = accountChanges[name]!;
      test("after the change", async () => {
        const { bedId, accountId } = await setup();
        const [given] = await requestFirst(
          () => give(bedId, accountId, "write"),
          () => sql.begin((tx) => change(tx, accountId)),
        );
        expect(given).toBe("write");
        expect(await grantsOf(accountId)).toEqual(left);
        expect(await give(bedId, accountId, "read")).toBe(then);
      });
      test("before the change", async () => {
        const { bedId, accountId } = await setup();
        expect(
          await requestSecond(
            (tx) => change(tx, accountId),
            () => give(bedId, accountId, "write"),
          ),
        ).toStartWith(atOnce);
        expect(await give(bedId, accountId, "write")).toBe(then);
        expect(await grantsOf(accountId)).toEqual([]);
        expect(await historyOf(accountId)).toEqual([]);
      });
    });

    test("an account that gets another owner in the meantime is judged by the new one", async () => {
      const { bedId, accountId } = await setup();
      const owner = await person();
      const change = (
        tx: TransactionSQL,
      ) => tx`UPDATE auth.service_accounts SET kind = 'user_delegated', delegated_user_id = ${owner}::uuid,
        owned_by_user_id = ${owner}::uuid, account_access = 'owner' WHERE id = ${accountId}::uuid`;
      expect(await requestSecond(change, () => give(bedId, accountId, "write"))).toMatch(/^409/);
      expect(await give(bedId, accountId, "write")).toBe("403 ACCOUNT_NOT_AVAILABLE");
      expect(await grantsOf(accountId)).toEqual([]);
    });

    describe("the object ends", () => {
      test("after the change", async () => {
        const { bedId, accountId } = await setup();
        await asExampleApp(async () => {
          const [given] = await requestFirst(
            () => give(bedId, accountId, "write"),
            () => sql.begin((tx) => endBed(tx, bedId)),
          );
          expect(given).toBe("write");
        });
        expect(await grantsOf(accountId)).toEqual([]);
      });
      test("before the change", async () => {
        const { bedId, accountId } = await setup();
        await asExampleApp(async () => {
          expect(
            await requestSecond(
              (tx) => endBed(tx, bedId),
              () => give(bedId, accountId, "write"),
            ),
          ).toBe("404 NOT_FOUND");
        });
        expect(await grantsOf(accountId)).toEqual([]);
      });
    });

    test("two people at once: the last change counts, and each answer names its own", async () => {
      const { bedId, accountId } = await setup();
      const second = await person();
      await share(bedId, { type: "user", userId: second }, "admin");
      const other = await inBrowserOf(second);
      const answers = await requestFirst(
        () => give(bedId, accountId, "write"),
        () => give(bedId, accountId, "read", other),
      );
      expect(answers).toEqual(["write", "read"]);
      expect(await grantsOf(accountId)).toEqual(["read"]);
      expect((await historyOf(accountId)).map(({ person, metadata }) => [person, metadata.previousLevel, metadata.level])).toEqual([
        [manager, null, "write"],
        [second, "write", "read"],
      ]);
    });

    test("somebody who holds the object too long gets nobody an error of the server, only the request to try again", async () => {
      const { bedId, accountId } = await setup();
      const reached = Promise.withResolvers<void>();
      const go = gate();
      const holding = sql.begin(async (tx) => {
        await tx`SELECT 1 FROM greenhouse_beds WHERE app_id = ${example.id} AND id = ${bedId} FOR UPDATE`;
        reached.resolve();
        await go.promise;
      });
      await reached.promise;
      const answers = await Promise.all([look(bedId, accountId), give(bedId, accountId, "read"), take(bedId, accountId)]);
      go.resolve();
      await holding;
      for (const answer of answers) expect(answer).toMatch(/^409/);
      expect(await grantsOf(accountId)).toEqual([]);
      expect(signals).not.toHaveBeenCalled();
    });
  });

  test("the running example app has the routes without a line of its own, and the bare one has none", async () => {
    await using full = await startExampleApp("full");
    await using bare = await startExampleApp("bare");
    const accountId = await organizationAccount();
    const access = await createAccess({ principal: { type: "user", userId: manager }, permission: "admin" });
    if (!access.ok) throw new Error(access.error.message);
    await sql`INSERT INTO greenhouse_bed_access (app_id, bed_id, access_id) VALUES (${full.id}, 'bed-south', ${access.data.id}::uuid)`;
    const at = (app: { id: string; baseUrl: string }, method: string, level?: Level) => {
      const path = objectServiceAccountsPath({ id: app.id, routes: exampleApp("full", { id: app.id }).options.routes });
      return fetch(`${app.baseUrl}${path}${accessPath("bed-south", accountId)}`, {
        method,
        headers: {
          cookie: (session as { credential: { cookie: string } }).credential.cookie,
          "sec-fetch-mode": "cors",
          "sec-fetch-site": "same-origin",
          "x-forwarded-for": uniqueCallerAddress(),
          ...(level ? { "content-type": "application/json" } : {}),
        },
        ...(level ? { body: JSON.stringify({ level }) } : {}),
      });
    };
    expect(await outcome(at(full, "PUT", "write"))).toBe("write");
    expect(await outcome(at(full, "GET"))).toBe("write");
    expect(await outcome(at(full, "DELETE"))).toBeNull();
    expect((await at(bare, "GET")).status).toBe(404);
  }, 60_000);
});
