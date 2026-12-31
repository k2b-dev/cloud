// An administrator stops keys and accounts, and only the intended requests stop. Every step is a real request: the
// administrator uses the routes of Core with a browser session, and each program uses its own API key or OAuth token.

import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { Hono } from "hono";
import { z } from "zod";
import oauthRoutes from "../../../apps/cloud/services/oauth/src/oauth";
import * as clients from "../../../apps/cloud/services/oauth/src/service/clients";
import { createAdminIdentityRoutes } from "../../../packages/cloud/src/api/admin-identity";
import meRoutes from "../../../packages/cloud/src/api/me";
import {
  CreatePersonServiceAccountResponseSchema,
  ListPersonServiceAccountsResponseSchema,
} from "../../../packages/cloud/src/contracts/person-service-accounts";
import { ApiKeyStateSchema } from "../../../packages/cloud/src/contracts/shared";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import * as connectionState from "../../../packages/cloud/src/runtime/connections";
import { type AuthContext, auth } from "../../../packages/cloud/src/server";
import { ensureManagedServiceAccount } from "../../../packages/cloud/src/services/object-service-accounts";
import { resourceEnded } from "../../../packages/cloud/src/services/resource-end";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("administer_accounts");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

const HOUR = 3_600_000;
/** `own` is an account of a person with rights of its own. */
type Sort = "agent" | "standalone" | "person" | "own" | "object";
const SORTS: readonly Sort[] = ["agent", "standalone", "person", "own", "object"];
const ofPerson = (sort: Sort) => sort === "person" || sort === "own";

suiteFor(
  "database",
  "valkey",
  "nats",
)("an administrator stops keys and accounts", () => {
  let number = 0;
  let adminId = "";
  const person = async (admin = false) => {
    const [row] = await sql<{ id: string }[]>`
      INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`stop-${++number}`}, 'local', 'user', ${`Stop ${number}`}, ${admin}) RETURNING id`;
    return row!.id;
  };
  const userOf = async (userId: string) => {
    const user = await loadCurrentUser({ userId });
    if (!user) throw new Error("Missing person");
    return user;
  };

  const admin = createAdminIdentityRoutes();
  const asked = async (
    userId: string,
    path: string,
    init: { method?: string; body?: unknown } = {},
    routes: { request: Hono["request"] } = admin,
  ) =>
    routes.request(path, {
      method: init.method ?? "GET",
      headers: {
        cookie: `session_token=${await createTestSession(userId)}`,
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        "x-forwarded-for": uniqueCallerAddress(),
      },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  const asAdmin = (path: string, init?: { method?: string; body?: unknown }) => asked(adminId, path, init);
  const setStatus = (id: string, status: "active" | "disabled") =>
    asAdmin(`/service-accounts/${id}`, { method: "PATCH", body: { status } });

  /** Runs as the application `boxes`, whose objects have the accounts of the sort "object". */
  const asBoxes = async <T>(run: () => Promise<T>): Promise<T> => {
    const own = connectionState.connections();
    const spy = spyOn(connectionState, "connections").mockReturnValue({ ...own, appId: "boxes" });
    try {
      return await run();
    } finally {
      spy.mockRestore();
    }
  };

  /** What the programs call: any page of an application that asks for a sign-in. */
  const application = new Hono<AuthContext>().get("/", auth.requireRole("authenticated"), (c) => c.body(null, 204));
  const statusFor = async (token: string) =>
    (await application.request("/", { headers: { authorization: `Bearer ${token}`, "x-forwarded-for": uniqueCallerAddress() } })).status;
  const statuses = (tokens: readonly string[]) => Promise.all(tokens.map(statusFor));

  /** An account of the sort with two keys. A person and an object have several keys only from before the changeover. */
  const account = async (sort: Sort, userId = adminId) => {
    const name = `Export ${++number}`;
    if (sort === "own") {
      const created = await serviceAccounts.createOwnOfPerson({ name, userId, createdBy: userId });
      if (!created.ok) throw new Error(created.error.message);
      return created.data.id;
    }
    const [row] =
      sort === "person"
        ? await sql<{ id: string }[]>`
            INSERT INTO auth.service_accounts (name, kind, delegated_user_id) VALUES (${name}, 'user_delegated', ${userId}::uuid) RETURNING id`
        : sort === "object"
          ? await sql<{ id: string }[]>`
              INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
              VALUES (${name}, 'resource_bound', 'boxes', 'box', ${crypto.randomUUID()}) RETURNING id`
          : await sql<{ id: string }[]>`INSERT INTO auth.service_accounts (name, kind) VALUES (${name}, ${sort}) RETURNING id`;
    return row!.id;
  };
  const key = async (serviceAccountId: string, expiresAt?: string) => {
    const facts = await serviceAccounts.get({ id: serviceAccountId });
    const created = await serviceAccountCredentials.createApiToken({
      serviceAccountId,
      name: `Key ${++number}`,
      // Several keys at one account of a person or an object have scopes. One with rights of its own never has any.
      scopes: facts?.owner?.kind === "person" && facts.access === "own" ? null : ["read"],
      ...(expiresAt ? { expiresAt } : {}),
    });
    if (!created.ok) throw new Error(created.error.message);
    return { id: created.data.credential.id, token: created.data.token };
  };
  /** An access token as a program gets it with the client secret of the account. */
  const oauthToken = async (serviceAccountId: string) => {
    const client = await clients.create({
      actor: await userOf(adminId),
      data: {
        name: `Client ${++number}`,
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
    const issue = () =>
      oauthRoutes.request("/oauth/token", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "x-forwarded-for": uniqueCallerAddress() },
        body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret ?? "" }),
      });
    const answer = await issue();
    expect(answer.status).toBe(200);
    return { token: z.object({ access_token: z.string() }).parse(await answer.json()).access_token, issue };
  };
  /** An object whose app has not taken its accounts over yet, as the changeover leaves them. */
  const waiting = async () => {
    const id = await account("object");
    const own = await key(id);
    await sql`UPDATE auth.service_accounts SET status = 'waiting', awaits_app = true WHERE id = ${id}::uuid`;
    return { id, token: own.token };
  };

  beforeAll(async () => {
    adminId = await person(true);
  });
  beforeEach(async () => {
    const [clock] = await sql<{ now: Date }[]>`SELECT clock_timestamp() AS now`;
    setSystemTime(clock!.now);
  });
  afterEach(() => setSystemTime());

  for (const sort of SORTS)
    test(`${sort}: one of two keys, then the account, then the account again`, async () => {
      const owner = ofPerson(sort) ? await person() : adminId;
      const id = await account(sort, owner);
      const first = await key(id);
      // An account of a person with rights of its own has one key at a time, so its second key comes after the first.
      const beside = sort === "own" ? null : await key(id);
      const other = await key(await account(sort, ofPerson(sort) ? await person() : adminId));
      // OAuth signs in with an account of the organization or of an object, never with one of a person
      const oauth = ofPerson(sort) ? null : await oauthToken(id);
      const before = [first.token, ...(beside ? [beside.token] : []), ...(oauth ? [oauth.token] : []), other.token];
      expect(await statuses(before)).toEqual(before.map(() => 204));

      expect((await asAdmin(`/service-accounts/${id}/api-keys/${first.id}`, { method: "DELETE" })).status).toBe(200);
      const second = beside ?? (await key(id));
      const own = [first.token, second.token, ...(oauth ? [oauth.token] : [])];
      expect(await statuses([...own, other.token])).toEqual([401, ...own.slice(1).map(() => 204), 204]);

      const disabled = await setStatus(id, "disabled");
      expect(disabled.status).toBe(200);
      expect(await disabled.json()).toMatchObject({ id, status: "disabled", waitsForApp: false });
      expect(await statuses([...own, other.token])).toEqual([...own.map(() => 401), 204]);
      if (oauth) expect((await oauth.issue()).status).toBeGreaterThanOrEqual(400);

      // The revoked key stays ended; what was only stopped works again.
      const enabled = await setStatus(id, "active");
      expect(enabled.status).toBe(200);
      expect(await enabled.json()).toMatchObject({ id, status: "active", waitsForApp: false });
      expect(await statuses([...own, other.token])).toEqual([401, ...own.slice(1).map(() => 204), 204]);
      const audited = await sql<{ action: string }[]>`SELECT action FROM audit.events WHERE target_id = ${id} AND outcome = 'allowed'`;
      expect(audited.map(({ action }) => action).sort()).toEqual(["service_account.disable", "service_account.enable"]);
    });

  test("the list of keys names the account and its owner for each key, and no kind and no scopes", async () => {
    const mia = await person();
    const owners = {
      agent: { kind: "organization" },
      standalone: { kind: "organization" },
      person: { kind: "person", userId: mia },
      own: { kind: "person", userId: mia },
      object: { kind: "resource", ref: { type: "boxes.box" } },
    } as const;
    for (const sort of SORTS) {
      const id = await account(sort, mia);
      const { id: keyId } = await key(id);
      const listed = z
        .object({ items: z.array(z.looseObject({ id: z.string(), serviceAccount: z.looseObject({ id: z.string() }) })) })
        .parse(await (await asAdmin(`/service-accounts/${id}/api-keys`)).json());
      expect(listed.items).toHaveLength(1);
      expect(listed.items[0]).toMatchObject({
        id: keyId,
        serviceAccount: { id, status: "active", waitsForApp: false },
        owner: owners[sort],
      });
      expect(listed.items[0]).not.toHaveProperty("scopes");
      expect(listed.items[0]!.serviceAccount).not.toHaveProperty("kind");
    }
  });

  test("every list says what stops a key, and a key signs in exactly when it is called active", async () => {
    const Listed = z.object({ items: z.array(z.looseObject({ id: z.string(), state: ApiKeyStateSchema })) });
    const inAdministration = async (accountId: string, keyId: string) =>
      Listed.parse(await (await asAdmin(`/service-accounts/${accountId}/api-keys`)).json()).items.find(({ id }) => id === keyId)?.state;
    const says = async (accountId: string, own: { id: string; token: string }, state: string) => {
      expect(await inAdministration(accountId, own.id)).toBe(state as never);
      expect((await serviceAccountCredentials.getOverview({ id: own.id }))?.state).toBe(state as never);
      expect(await statusFor(own.token), state).toBe(state === "active" ? 204 : 401);
    };

    const mia = await person();
    const ofMia = await account("person", mia);
    const personal = await key(ofMia);
    /** What the person reads of the own key: in the service, and as the page "Service accounts" does. */
    const saysToo = async (state: string) => {
      await says(ofMia, personal, state);
      expect((await serviceAccountCredentials.listForDelegatedUser({ userId: mia })).map((listed) => listed.state)).toEqual([
        state as never,
      ]);
    };
    await saysToo("active");

    // An administrator disables the account: the person sees it, sees nothing else of it and cannot lift it.
    expect((await setStatus(ofMia, "disabled")).status).toBe(200);
    await saysToo("account_disabled");
    const answer = await (await asked(mia, "/service-accounts", {}, meRoutes)).json();
    expect(answer).toMatchObject({ items: [{ id: ofMia, status: "disabled", key: { id: personal.id, state: "account_disabled" } }] });
    for (const more of ["serviceAccount", "owner", "waitsForApp", "disabledBy"]) expect(answer.items[0]).not.toHaveProperty(more);
    expect(JSON.stringify(answer)).not.toContain(adminId);
    expect((await asked(mia, `/service-accounts/${ofMia}`, { method: "PATCH", body: { status: "active" } })).status).toBe(403);
    await saysToo("account_disabled");
    expect((await setStatus(ofMia, "active")).status).toBe(200);
    await saysToo("active");

    // The person behind the account may not sign in, for as long as it lasts.
    await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${mia}::uuid`;
    await saysToo("owner_locked");
    await sql`UPDATE auth.users SET status = 'active', account_expires = now() - interval '1 minute' WHERE id = ${mia}::uuid`;
    await saysToo("owner_expired");
    await sql`UPDATE auth.users SET account_expires = NULL WHERE id = ${mia}::uuid`;
    await saysToo("active");

    // The end of the key itself comes first: enabling the account would not bring it back.
    await setStatus(ofMia, "disabled");
    await sql`UPDATE auth.service_account_credentials SET expires_at = now() - interval '1 minute' WHERE id = ${personal.id}::uuid`;
    await saysToo("expired");
    expect((await asAdmin(`/service-accounts/${ofMia}/api-keys/${personal.id}`, { method: "DELETE" })).status).toBe(200);
    await says(ofMia, personal, "revoked");

    // The same for an account of the person with rights of its own, which the person reads from a route of its own.
    const lea = await person();
    const ofLea = await account("own", lea);
    const nightly = await key(ofLea);
    const mine = async () =>
      ListPersonServiceAccountsResponseSchema.parse(await (await asked(lea, "/service-accounts", {}, meRoutes)).json()).items;
    const saysToLea = async (state: string, status = "active") => {
      await says(ofLea, nightly, state);
      expect(await mine()).toMatchObject([{ id: ofLea, status, key: { id: nightly.id, state } }]);
    };
    await saysToLea("active");
    expect((await setStatus(ofLea, "disabled")).status).toBe(200);
    await saysToLea("account_disabled", "disabled");
    expect(await (await asked(lea, "/service-accounts", {}, meRoutes)).text()).not.toContain(adminId);
    expect((await asked(lea, `/service-accounts/${ofLea}`, { method: "PATCH", body: { status: "active" } })).status).toBe(403);
    // Another account of the same person does not lift it.
    const another = await asked(lea, "/service-accounts", { method: "POST", body: { access: "own", name: "Another", key: {} } }, meRoutes);
    expect(another.status).toBe(201);
    const { account: other, key: otherKey } = CreatePersonServiceAccountResponseSchema.parse(await another.json());
    if (!otherKey) throw new Error("The new account has no key");
    expect(await statuses([nightly.token, otherKey.token])).toEqual([401, 204]);
    await sql`DELETE FROM auth.service_accounts WHERE id = ${other.id}::uuid`;
    await saysToLea("account_disabled", "disabled");
    expect((await setStatus(ofLea, "active")).status).toBe(200);
    await saysToLea("active");
    await sql`UPDATE auth.service_account_credentials SET expires_at = now() - interval '1 minute' WHERE id = ${nightly.id}::uuid`;
    await setStatus(ofLea, "disabled");
    await saysToLea("expired", "disabled");
    await setStatus(ofLea, "active");
    expect((await asAdmin(`/service-accounts/${ofLea}/api-keys/${nightly.id}`, { method: "DELETE" })).status).toBe(200);
    await says(ofLea, nightly, "revoked");
    expect(await mine()).toMatchObject([{ id: ofLea, status: "active", key: null }]);
    // What an administrator disabled stays disabled, and the person can still end its key.
    const next = await key(ofLea);
    await setStatus(ofLea, "disabled");
    const ended = await asked(lea, `/service-accounts/${ofLea}/keys/${next.id}`, { method: "DELETE" }, meRoutes);
    expect([ended.status, await ended.json()]).toMatchObject([200, { id: ofLea, status: "disabled", key: null }]);
    expect(await mine()).toMatchObject([{ id: ofLea, status: "disabled", key: null }]);

    const object = await account("object");
    const ofObject = await key(object);
    await says(object, ofObject, "active");
    await sql`UPDATE auth.service_accounts SET status = 'waiting', awaits_app = true WHERE id = ${object}::uuid`;
    await says(object, ofObject, "account_waiting");
    await setStatus(object, "disabled");
    await says(object, ofObject, "account_disabled");
  });

  test("an account that waits for its app cannot be enabled past the wait, whichever way it came there", async () => {
    // It waits.
    const direct = await waiting();
    const refused = await setStatus(direct.id, "active");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "SERVICE_ACCOUNT_WAITING" });
    expect(await statusFor(direct.token)).toBe(401);

    // It was disabled while it waited: enabled again, it waits again.
    const stopped = await waiting();
    expect(await (await setStatus(stopped.id, "disabled")).json()).toMatchObject({ status: "disabled", waitsForApp: true });
    expect(await (await setStatus(stopped.id, "active")).json()).toMatchObject({ status: "waiting", waitsForApp: true });
    expect(await statusFor(stopped.token)).toBe(401);
    expect((await setStatus(stopped.id, "active")).status).toBe(409);

    // It was disabled before the wait began, as the changeover finds accounts that an administrator had stopped.
    const before = await account("object");
    const { token } = await key(before);
    expect((await setStatus(before, "disabled")).status).toBe(200);
    await sql`UPDATE auth.service_accounts SET awaits_app = true WHERE id = ${before}::uuid`;
    expect(await (await setStatus(before, "active")).json()).toMatchObject({ status: "waiting", waitsForApp: true });
    expect(await statusFor(token)).toBe(401);
  });

  test("enabling brings back nothing that has ended", async () => {
    for (const sort of SORTS) {
      const id = await account(sort, sort === "person" ? await person() : adminId);
      const inAnHour = () => key(id, new Date(Date.now() + HOUR).toISOString());
      const revoked = await key(id);
      // An account of a person with rights of its own has one key at a time, so its second key comes after the first.
      const beside = sort === "own" ? null : await inAnHour();
      expect(await statusFor(revoked.token), sort).toBe(204);
      expect((await asAdmin(`/service-accounts/${id}/api-keys/${revoked.id}`, { method: "DELETE" })).status).toBe(200);
      const short = beside ?? (await inAnHour());
      expect(await statusFor(short.token), sort).toBe(204);
      await sql`UPDATE auth.service_account_credentials SET expires_at = now() - interval '1 minute' WHERE id = ${short.id}::uuid`;
      expect((await setStatus(id, "disabled")).status).toBe(200);
      expect((await setStatus(id, "active")).status).toBe(200);
      expect(await statuses([revoked.token, short.token]), sort).toEqual([401, 401]);
    }
  });

  test("an account whose object or person is gone cannot be enabled any more", async () => {
    const mia = await person();
    const ofPerson = await account("person", mia);
    const personal = await key(ofPerson);
    await setStatus(ofPerson, "disabled");
    await sql`DELETE FROM auth.users WHERE id = ${mia}::uuid`;
    expect((await setStatus(ofPerson, "active")).status).toBe(404);
    expect(await statusFor(personal.token)).toBe(401);

    const boxId = crypto.randomUUID();
    const bound = await serviceAccounts.createResourceBound({ name: "Box", appId: "boxes", resourceType: "box", resourceId: boxId });
    if (!bound.ok) throw new Error(bound.error.message);
    const ofObject = await key(bound.data.id);
    await setStatus(bound.data.id, "disabled");
    await asBoxes(() => sql.begin((tx) => resourceEnded(tx, { type: "boxes.box", id: boxId })));
    expect((await setStatus(bound.data.id, "active")).status).toBe(404);
    expect(await statusFor(ofObject.token)).toBe(401);

    // The database lets a disabled account come to an object that has ended, but none can become active there.
    const [late] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, status, app_id, resource_type, resource_id)
      VALUES ('Late', 'resource_bound', 'disabled', 'boxes', 'box', ${boxId}) RETURNING id`;
    const refused = await setStatus(late!.id, "active");
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "SERVICE_ACCOUNT_OBJECT_ENDED" });
    expect((await serviceAccounts.get({ id: late!.id }))?.status).toBe("disabled");
  });

  test("an account that an application keeps for an automation is stopped here, and the application finds it disabled", async () => {
    const automation = { owner: { type: "boxes.box", id: crypto.randomUUID() }, for: { type: "boxes.rule", id: "1" }, name: "Box rule" };
    const kept = () => asBoxes(() => ensureManagedServiceAccount(automation));
    const created = await kept();
    if (!created.ok) throw new Error(created.error.message);
    const { id } = created.data;
    for (const status of ["disabled", "active"] as const) {
      const changed = await setStatus(id, status);
      expect(changed.status).toBe(200);
      expect(await changed.json()).toMatchObject({ id, status, managedBy: { appId: "boxes", for: automation.for } });
      expect(await kept()).toMatchObject({ ok: true, data: { id, status } });
    }
  });

  test("an application's own account and an account of Code are stopped elsewhere, and nobody else reaches any of it", async () => {
    const [app] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
      VALUES (${`app-${++number}`}, 'resource_bound', ${`shelf${number}`}, 'cloud.app', ${`shelf${number}`}) RETURNING id`;
    const [code] = await sql<{ id: string }[]>`
      INSERT INTO auth.service_accounts (name, kind, status) VALUES (${`code:demo.box:${++number}`}, 'code', 'disabled') RETURNING id`;
    for (const [id, reason] of [
      [app!.id, "SERVICE_ACCOUNT_OF_APP"],
      [code!.id, "SERVICE_ACCOUNT_OF_CODE"],
    ] as const)
      for (const status of ["active", "disabled"] as const) {
        const refused = await setStatus(id, status);
        expect(refused.status, `${reason} ${status}`).toBe(409);
        expect(await refused.json()).toMatchObject({ code: reason });
      }
    expect((await serviceAccounts.get({ id: app!.id }))?.status).toBe("active");
    expect((await serviceAccounts.get({ id: code!.id }))?.status).toBe("disabled");

    const stranger = await person();
    const id = await account("agent");
    const own = await key(id);
    for (const [path, init] of [
      ["/service-accounts", {}],
      [`/service-accounts/${id}`, {}],
      [`/service-accounts/${id}`, { method: "PATCH", body: { status: "disabled" } }],
      [`/service-accounts/${id}/api-keys`, {}],
      [`/service-accounts/${id}/api-keys`, { method: "POST", body: { name: "Mine" } }],
      [`/service-accounts/${id}/api-keys/${own.id}`, { method: "DELETE" }],
    ] as const)
      expect((await asked(stranger, path, init)).status, path).toBe(403);
    expect(await statusFor(own.token)).toBe(204);
  });
});
