// An account of a person with rights of its own, with real keys and real live sockets: every change that takes the person's
// right to manage an object, or the person's sign-in, ends what the account does with the next request and on open connections.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { SQLQuery } from "bun";
import { Hono } from "hono";
import { websocket } from "hono/bun";
import { z } from "zod";
import { commandStillAuthorized } from "../../../apps/cloud/services/mail/src/service/command-authorization";
import { createMailbox } from "../../../apps/cloud/services/mail/src/service/mailboxes";
import { bindResourceAppAccess } from "../../../packages/cloud/src/_internal/app-access-resources";
import { createAccountsEntitiesRoutes } from "../../../packages/cloud/src/api/accounts-entities";
import me from "../../../packages/cloud/src/api/me";
import { appAccess, compileAppAccess } from "../../../packages/cloud/src/contracts/app-access";
import {
  ChangedPersonServiceAccountKeySchema,
  CreatePersonServiceAccountResponseSchema,
} from "../../../packages/cloud/src/contracts/person-service-accounts";
import { wakeIdentityAccessChanged } from "../../../packages/cloud/src/events/app-access";
import { defineLive, stopLiveEngines } from "../../../packages/cloud/src/events/live";
import { startLiveDelivery } from "../../../packages/cloud/src/events/live-delivery";
import type { LiveChannel } from "../../../packages/cloud/src/events/live-engine";
import { sql } from "../../../packages/cloud/src/runtime/clients";
import {
  type AuthContext,
  actorCredentialScopeCeiling,
  auth,
  createAccess,
  createPermissionContext,
  getEffectivePermissions,
  grantRule,
  type RequestAuthority,
  type RequestCaller,
  userFromActor,
} from "../../../packages/cloud/src/server";
import { accountsAppService } from "../../../packages/cloud/src/services";
import { canUseApp } from "../../../packages/cloud/src/services/app-access";
import { useRegisteredTestApp } from "../../../packages/cloud/src/services/identity/application.test-fixture";
import { serviceAccountCredentials } from "../../../packages/cloud/src/services/service-account-credentials";
import { serviceAccounts } from "../../../packages/cloud/src/services/service-accounts";
import { session } from "../../../packages/cloud/src/services/session";
import { createTestSession } from "../../../packages/cloud/src/services/session/session.test-fixture";
import { loadCurrentUser } from "../../../packages/cloud/src/services/session/user";
import * as settings from "../../../packages/cloud/src/services/settings";
import { uniqueCallerAddress } from "../../../scripts/fixtures/caller-address";
import { meterSql } from "../../../scripts/fixtures/sql-meter";
import { suiteFor, testInfra, useMigratedDatabase } from "../../../scripts/fixtures/test-infra";

if (testInfra.database && testInfra.valkey && testInfra.nats) {
  const database = await useMigratedDatabase("own_account");
  afterAll(() => database.drop());
}
await import("../../../scripts/fixtures/authorization-preload");

const APP = "ownaccounttest";
/** The same objects in an application that only signed-in people enter. */
const RULED_APP = "ownaccountruled";
/** Objects of the test application: the entries that apply to each. */
const things = new Map<string, string[]>();
const scope = z.object({ key: z.string() }).strict();
const channels = {
  thing: {
    eventOnly: true,
    scope,
    keys: async ({ key }: { key: string }) => [key],
    authorize: async (key, viewers) => {
      const levels = await getEffectivePermissions({
        accessIds: things.get(key) ?? [],
        subjects: viewers.map((viewer) => viewer.accessSubject),
      });
      return new Set(viewers.filter((_, index) => levels[index] !== "none").map((viewer) => viewer.id));
    },
  } satisfies LiveChannel<typeof scope>,
};
const event = z.object({ n: z.number() });
const live = defineLive({ appId: APP, event });
const ruledLive = defineLive({ appId: RULED_APP, event });

let seen: { caller: RequestCaller; authority: RequestAuthority } | undefined;
const app = new Hono<AuthContext>()
  .get("/me", auth.requireRole("authenticated"), (c) => {
    seen = { caller: auth.getCaller(c), authority: auth.getAuthority(c) };
    return c.json(seen.caller);
  })
  .get("/mine", auth.requireUser(), (c) => c.json({ mine: true }))
  .get("/things/:key", auth.requireRole("authenticated"), async (c) => {
    const [level] = await getEffectivePermissions({
      accessIds: things.get(c.req.param("key")) ?? [],
      subjects: [c.get("accessSubject")],
    });
    return level === "none" ? c.json({ message: "Not found" }, 404) : c.json({ level });
  })
  .route("/accounts", createAccountsEntitiesRoutes())
  .route("/api/me", me)
  .route("/live", live.routes(channels))
  .route("/ruled/live", ruledLive.routes(channels));
let server: ReturnType<typeof Bun.serve> | undefined;

/** Bun's client accepts headers; the DOM typing of `WebSocket` does not know them. */
const BunWebSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;
const open = async (headers: Record<string, string>, key: string, path = "/live") => {
  const state = { frames: [] as string[], closed: null as { code: number; reason: string; at: number } | null };
  let socket: WebSocket;
  const connect = async () => {
    const current = new BunWebSocket(`ws://127.0.0.1:${server?.port}${path}`, { headers });
    socket = current;
    current.onmessage = (message) => {
      const frame = z.object({ t: z.string(), id: z.string().optional() }).parse(JSON.parse(String(message.data)));
      if (frame.id === "s") state.frames.push(frame.t);
    };
    current.onclose = (close) => {
      // Two changes of access while it subscribes: the server asks to connect again, as the client in the browser does.
      if (close.reason === "access_changing" && state.frames.length === 0)
        return void Bun.sleep(250)
          .then(connect)
          .catch(() => ended(close));
      ended(close);
    };
    await new Promise<void>((resolve, reject) => {
      current.onopen = () => resolve();
      current.onerror = () => reject(new Error("The live socket did not open"));
    });
    current.send(JSON.stringify({ t: "sub", id: "s", channel: "thing", scope: { key } }));
  };
  const ended = (close: CloseEvent) => {
    state.closed = { code: close.code, reason: close.reason, at: Date.now() };
  };
  await connect();
  return { socket: { close: () => socket.close() }, state };
};
/** A connection that ended says why, instead of letting the test wait for its time. */
const isReady = (state: { frames: string[]; closed: { code: number; reason: string } | null }) => {
  if (state.closed) throw new Error(`Closed before it was ready: ${state.closed.code} ${state.closed.reason}`);
  return state.frames.includes("ready");
};
const until = async (condition: () => boolean, what: string) => {
  const deadline = Date.now() + 8_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`Not in time: ${what}`);
    await Bun.sleep(10);
  }
};

let count = 0;
const idOf = (rows: { id: string }[]) => {
  const id = rows[0]?.id;
  if (!id) throw new Error("The fixture row is missing");
  return id;
};
const addPerson = async (profile: "user" | "guest" = "user", admin = false) =>
  idOf(
    await sql`INSERT INTO auth.users (uid, provider, profile, display_name, admin)
      VALUES (${`own-account-${++count}`}, 'local', ${profile}, 'Mia Muster', ${admin}) RETURNING id`,
  );
const addGroup = async () => {
  const name = `own-account-group-${++count}`;
  return idOf(await sql`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`);
};
const withKey = async (account: Awaited<ReturnType<typeof serviceAccounts.createOwnOfPerson>>, scopes: string[] | null) => {
  if (!account.ok) throw new Error(account.error.message);
  const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: account.data.id, name: account.data.name, scopes });
  if (!key.ok) throw new Error(key.error.message);
  return {
    id: account.data.id,
    keyId: key.data.credential.id,
    headers: { authorization: `Bearer ${key.data.token}`, "x-forwarded-for": uniqueCallerAddress() },
  };
};
const addAccount = async (userId: string, name = `Backup ${++count}`) =>
  withKey(await serviceAccounts.createOwnOfPerson({ name, userId, createdBy: userId }), null);
const addAgent = async (scopes: string[] | null) =>
  withKey(await serviceAccounts.createStandalone({ name: `Agent ${++count}`, kind: "agent" }), scopes);
const addPersonalKey = async (userId: string, scopes: string[] | null = ["read", "write"]) => {
  const account = await serviceAccounts.createUserDelegated({ name: `Personal ${++count}`, delegatedUserId: userId, createdBy: userId });
  if (!account.ok) throw new Error(account.error.message);
  const key = await serviceAccountCredentials.createApiToken({ serviceAccountId: account.data.id, name: "Key", scopes });
  if (!key.ok) throw new Error(key.error.message);
  return { authorization: `Bearer ${key.data.token}`, "x-forwarded-for": uniqueCallerAddress() };
};
/** An entry for a person or a group with Manage, or without a target for everybody with Read. */
const share = async (key: string, target: { userId?: string; groupId?: string }) => {
  const id = idOf(
    await sql`INSERT INTO auth.access (user_id, group_id, permission)
      VALUES (${target.userId ?? null}::uuid, ${target.groupId ?? null}::uuid, ${target.userId || target.groupId ? "admin" : "read"}) RETURNING id`,
  );
  things.set(key, [...(things.get(key) ?? []), id]);
  return id;
};
const addTo = async (key: string, serviceAccountId: string, permission: "read" | "write" = "write") => {
  const ids = things.get(key) ?? [];
  const [account] = await sql<{ owner: string | null }[]>`
    SELECT owned_by_user_id AS owner FROM auth.service_accounts WHERE id = ${serviceAccountId}::uuid`;
  const granted = await createAccess({
    principal: { type: "service_account", serviceAccountId },
    permission,
    resourceAccess: { own: ids, inherited: null },
    requestedBy: account?.owner ? { type: "user", userId: account.owner } : null,
  });
  if (!granted.ok) throw new Error(granted.error.message);
  things.set(key, [...ids, granted.data.id]);
};
const get = async (headers: Record<string, string>, path: string) => {
  const answer = await app.request(path, { headers });
  return { status: answer.status, text: await answer.text() };
};
const authorityOf = async (headers: Record<string, string>) => {
  seen = undefined;
  expect((await get(headers, "/me")).status).toBe(200);
  if (!seen) throw new Error("Nobody signed in");
  return (seen as { authority: RequestAuthority }).authority;
};
const join = (userId: string, groupId: string) =>
  sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${userId}::uuid, ${groupId}::uuid)`;

suiteFor(
  "database",
  "valkey",
  "nats",
)("an account of a person with rights of its own", () => {
  let running: ((() => Promise<void>) | null)[] = [];
  useRegisteredTestApp(APP);
  useRegisteredTestApp(RULED_APP, compileAppAccess(appAccess.signedIn()));
  const startLive = async () => {
    for (const appId of [APP, RULED_APP, "core"]) running.push(await startLiveDelivery(appId));
  };
  const stopLive = async () => {
    for (const stop of running) await stop?.();
    running = [];
  };
  beforeAll(async () => {
    server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: app.fetch, websocket });
    await startLive();
  });
  afterAll(async () => {
    stopLiveEngines();
    await stopLive();
    await server?.stop(true);
  });

  test("a sign-in names its person, brings nothing of them, and costs as many statements as any other key", async () => {
    const person = await addPerson("user", true);
    const account = await addAccount(person, "Backup");
    const answer = await get(account.headers, "/me");
    expect(JSON.parse(answer.text)).toMatchObject({
      account: { kind: "service_account", id: account.id, name: "Backup", ownerName: "Mia Muster" },
      person: null,
      credential: { kind: "api_key", scopes: null },
    });
    expect(answer.text).not.toContain(person);
    const { actor, accessSubject } = await authorityOf(account.headers);
    if (actor.kind !== "service_account") throw new Error("fixture");
    // Every way in which an application loads "my things" finds no person here.
    expect(userFromActor(actor)).toBeNull();
    expect(actor.delegatedUser).toBeNull();
    expect(actor.serviceAccount).toMatchObject({ kind: null, delegatedUserId: null, createdBy: person });
    expect(accessSubject).toEqual({ type: "service_account", serviceAccountId: account.id });
    expect((await get(account.headers, "/mine")).status).toBe(403);

    const organization = idOf(await sql`INSERT INTO auth.service_accounts (name, kind) VALUES ('Organization', 'standalone') RETURNING id`);
    const other = await serviceAccountCredentials.createApiToken({
      serviceAccountId: organization,
      name: "Key",
      scopes: null,
    });
    if (!other.ok) throw new Error(other.error.message);
    const headers = { authorization: `Bearer ${other.data.token}`, "x-forwarded-for": uniqueCallerAddress() };
    await get(headers, "/me");
    // The meter counts what the whole process asks, so nothing may run beside the two sign-ins.
    await stopLive();
    const meter = await meterSql();
    try {
      const own = await meter.during(() => get(account.headers, "/me"));
      const organizational = await meter.during(() => get(headers, "/me"));
      expect(own.length).toBeGreaterThan(0);
      expect(own.length).toBe(organizational.length);
    } finally {
      await meter.close();
      await startLive();
    }
  });

  test("a person creates one, gives it access and ends its key: the next request and the open connection end", async () => {
    const [anna, jonas] = [await addPerson("user", true), await addPerson()];
    const [annas, jonass] = [await createTestSession(anna), await createTestSession(jonas)];
    const send = (session: string, method: string, path: string, body?: unknown) =>
      app.request(`/api/me/service-accounts${path}`, {
        method,
        headers: { authorization: `Bearer ${session}`, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const answer = await send(annas, "POST", "", { access: "own", name: "Backup", key: {} });
    expect(answer.status).toBe(201);
    const { account, key: first } = CreatePersonServiceAccountResponseSchema.parse(await answer.json());
    if (!first) throw new Error("The new account has no key");
    const { id: keyId, token } = first;
    const headers = { authorization: `Bearer ${token}`, "x-forwarded-for": uniqueCallerAddress() };

    const signedIn = await get(headers, "/me");
    expect(JSON.parse(signedIn.text)).toMatchObject({
      account: { kind: "service_account", id: account.id, name: "Backup", ownerName: "Mia Muster" },
      person: null,
      credential: { kind: "api_key", scopes: null },
    });
    expect(signedIn.text).not.toContain(anna);

    const personal = await addPersonalKey(anna, null);
    await get(personal, "/me");
    await stopLive();
    const meter = await meterSql();
    try {
      const own = await meter.during(() => get(headers, "/me"));
      const usual = await meter.during(() => get(personal, "/me"));
      expect(own.length).toBeGreaterThan(0);
      expect(own.length).toBeLessThanOrEqual(usual.length);
    } finally {
      await meter.close();
      await startLive();
    }

    const key = `thing-${++count}`;
    await share(key, { userId: anna });
    expect((await get(headers, `/things/${key}`)).status).toBe(404);
    await addTo(key, account.id);
    expect((await get(headers, `/things/${key}`)).status).toBe(200);
    const { socket, state } = await open(headers, key);
    try {
      await until(() => isReady(state), "the subscription is ready");
      const path = `/${account.id}/keys/${keyId}`;
      expect((await send(jonass, "DELETE", path)).status).toBe(404);
      expect((await get(headers, `/things/${key}`)).status).toBe(200);
      expect((await send(annas, "DELETE", path)).status).toBe(200);
      expect((await get(headers, `/things/${key}`)).status).toBe(401);
      await until(() => state.closed !== null, "the key has ended");
      expect(state.closed?.code).toBe(1008);
    } finally {
      socket.close();
    }
    // The account keeps what it was given, so another key would open the same.
    const again = await serviceAccountCredentials.createApiToken({ serviceAccountId: account.id, name: "Backup", scopes: null });
    if (!again.ok) throw new Error(again.error.message);
    const next = { authorization: `Bearer ${again.data.token}`, "x-forwarded-for": uniqueCallerAddress() };
    expect(await get(next, `/things/${key}`)).toEqual({ status: 200, text: JSON.stringify({ level: "write" }) });
  });

  const ends = ["replacing the key", "removing the key", "deleting the account", "disabling by an administrator"] as const;
  test.each((["own", "owner"] as const).flatMap((access) => ends.map((way) => ({ access, way }))))(
    "$way ends the next request and the open connection of an account with access $access",
    async ({ access, way }) => {
      const anna = await addPerson();
      const session = await createTestSession(anna);
      const send = (method: string, path: string, body?: unknown) =>
        app.request(`/api/me/service-accounts${path}`, {
          method,
          headers: { authorization: `Bearer ${session}`, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
      const { account, key: first } = CreatePersonServiceAccountResponseSchema.parse(
        await (await send("POST", "", { access, name: "Backup", key: {} })).json(),
      );
      if (!first) throw new Error("The new account has no key");
      const headersFor = (token: string) => ({ authorization: `Bearer ${token}`, "x-forwarded-for": uniqueCallerAddress() });
      const headers = headersFor(first.token);
      const key = `thing-${++count}`;
      await share(key, { userId: anna });
      if (access === "own") await addTo(key, account.id);
      expect((await get(headers, `/things/${key}`)).status).toBe(200);
      const { socket, state } = await open(headers, key);
      try {
        await until(() => isReady(state), "the subscription is ready");
        const keyPath = `/${account.id}/keys/${first.id}`;
        const answer =
          way === "replacing the key"
            ? await send("POST", `${keyPath}/replace`, {})
            : way === "removing the key"
              ? await send("DELETE", keyPath)
              : way === "deleting the account"
                ? await send("DELETE", `/${account.id}`)
                : null;
        if (answer) expect(answer.ok).toBe(true);
        else expect((await serviceAccounts.setStatus({ id: account.id, status: "disabled" })).ok).toBe(true);
        expect((await get(headers, `/things/${key}`)).status).toBe(401);
        await until(() => state.closed !== null, way);
        expect(state.closed?.code).toBe(1008);
        if (way !== "replacing the key" || !answer) return;
        const next = ChangedPersonServiceAccountKeySchema.parse(await answer.json());
        expect((await get(headersFor(next.key.token), `/things/${key}`)).status).toBe(200);
      } finally {
        socket.close();
      }
    },
  );

  // The help of `cld`, the routes and the documentation tell people this before they end a key.
  test.each(ends.slice(0, 3))("after %s, Mail no longer sends an email that was scheduled with the key", async (way) => {
    const user = await loadCurrentUser({ userId: await addPerson() });
    if (!user) throw new Error("Missing fixture account");
    const mailbox = await createMailbox(
      { actor: { kind: "user", user }, accessSubject: { type: "user", userId: user.id }, requestId: "own-account" },
      { name: "Office" },
    );
    if (!mailbox.ok) throw new Error(mailbox.error.message);
    const session = await createTestSession(user.id);
    const send = (method: string, path: string, body?: unknown) =>
      app.request(`/api/me/service-accounts${path}`, {
        method,
        headers: { authorization: `Bearer ${session}`, "content-type": "application/json", "x-forwarded-for": uniqueCallerAddress() },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const { account, key } = CreatePersonServiceAccountResponseSchema.parse(
      await (await send("POST", "", { access: "owner", name: "Newsletter", key: {} })).json(),
    );
    if (!key) throw new Error("The new account has no key");
    const maySend = () =>
      commandStillAuthorized(
        {
          id: crypto.randomUUID(),
          kind: "send",
          target: { draftId: crypto.randomUUID() },
          mailbox_id: mailbox.data.id,
          actor_kind: "service_account",
          actor_id: account.id,
          initiator_actor_kind: null,
          initiator_actor_id: null,
          access_subject_kind: "user",
          access_subject_id: user.id,
          credential_scopes: [],
          credential_id: key.id,
          credential_expires_at: null,
        },
        "write",
      );
    expect(await maySend()).toBe(true);
    const keyPath = `/${account.id}/keys/${key.id}`;
    const answer =
      way === "replacing the key"
        ? await send("POST", `${keyPath}/replace`, {})
        : await send("DELETE", way === "removing the key" ? keyPath : `/${account.id}`);
    expect(answer.ok).toBe(true);
    expect(await maySend()).toBe(false);
  });

  type At = { person: string; group: string; child: string; row: string };
  type Change = { by: "person" | "group" | "nested"; end: (at: At) => Promise<unknown>; back?: (at: At) => Promise<unknown> };
  const removals: Record<string, Change> = {
    "the person is removed": { by: "person", end: ({ row }) => sql`DELETE FROM auth.access WHERE id = ${row}::uuid` },
    "the level is lowered": {
      by: "person",
      end: ({ row }) => sql`UPDATE auth.access SET permission = 'write' WHERE id = ${row}::uuid`,
      back: ({ row }) => sql`UPDATE auth.access SET permission = 'admin' WHERE id = ${row}::uuid`,
    },
    "the person leaves the group": {
      by: "group",
      end: ({ person, group }) => sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${person}::uuid AND group_id = ${group}::uuid`,
      back: ({ person, group }) => join(person, group),
    },
    "the person leaves the nested group": {
      by: "nested",
      end: ({ person, child }) => sql`DELETE FROM auth.user_groups_v2 WHERE user_id = ${person}::uuid AND group_id = ${child}::uuid`,
      back: ({ person, child }) => join(person, child),
    },
    "the nested group leaves its group": {
      by: "nested",
      end: ({ group, child }) =>
        sql`DELETE FROM auth.group_groups_v2 WHERE parent_group_id = ${group}::uuid AND child_group_id = ${child}::uuid`,
      back: ({ group, child }) =>
        sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${group}::uuid, ${child}::uuid)`,
    },
    "the group is deleted": { by: "group", end: ({ group }) => sql`DELETE FROM auth.groups WHERE id = ${group}::uuid` },
  };
  test.each(Object.keys(removals))("%s: the next request is refused and the open subscription ends", async (name) => {
    const change = removals[name];
    if (!change) throw new Error("fixture");
    const person = await addPerson();
    const [group, child] = [await addGroup(), await addGroup()];
    const key = `thing-${++count}`;
    if (change.by === "nested")
      await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${group}::uuid, ${child}::uuid)`;
    if (change.by !== "person") await join(person, change.by === "nested" ? child : group);
    const row = await share(key, change.by === "person" ? { userId: person } : { groupId: group });
    const account = await addAccount(person);
    await addTo(key, account.id);
    const at = { person, group, child, row };
    expect(await get(account.headers, `/things/${key}`)).toEqual({ status: 200, text: JSON.stringify({ level: "write" }) });
    const { socket, state } = await open(account.headers, key);
    try {
      await until(() => isReady(state), "the subscription is ready");
      expect(state.frames).toEqual(["ready"]);
      await change.end(at);
      wakeIdentityAccessChanged();
      expect((await get(account.headers, `/things/${key}`)).status).toBe(404);
      await until(() => state.frames.includes("revoked"), name);
      if (!change.back) return;
      await change.back(at);
      expect((await get(account.headers, `/things/${key}`)).status).toBe(200);
    } finally {
      socket.close();
    }
  });

  const setPerson = (set: () => SQLQuery) => (person: string) => sql`UPDATE auth.users SET ${set()} WHERE id = ${person}::uuid`;
  const category = (enabled: boolean) => async () => settings.set("user.category.login.enabled", enabled);
  const states: Record<string, { end: (person: string) => Promise<unknown>; back?: (person: string) => Promise<unknown>; signsIn?: true }> =
    {
      locked: { end: setPerson(() => sql`status = 'locked'`), back: setPerson(() => sql`status = 'active'`) },
      expired: {
        end: setPerson(() => sql`account_expires = now() - interval '1 second'`),
        back: setPerson(() => sql`account_expires = NULL`),
      },
      disabled: { end: category(false), back: category(true) },
      deleted: { end: (person) => sql`DELETE FROM auth.users WHERE id = ${person}::uuid` },
      // The account has its own key, so only what is open ends.
      "signed out everywhere": { end: (person) => session.revokeAllForUser(person), signsIn: true },
    };
  test.each(Object.keys(states))("the person is %s: the account's connections end and it signs in only as they may", async (name) => {
    const change = states[name];
    if (!change) throw new Error("fixture");
    const person = await addPerson();
    const key = `thing-${++count}`;
    await share(key, { userId: person });
    const account = await addAccount(person);
    await addTo(key, account.id);
    const { socket, state } = await open(account.headers, key);
    try {
      await until(() => isReady(state), "the subscription is ready");
      await change.end(person);
      wakeIdentityAccessChanged();
      expect((await get(account.headers, `/things/${key}`)).status).toBe(change.signsIn ? 200 : 401);
      await until(() => state.closed !== null, name);
      expect(state.closed?.code).toBe(1008);
    } finally {
      socket.close();
      await change.back?.(person);
    }
    if (change.back) expect((await get(account.headers, `/things/${key}`)).status).toBe(200);
  });

  // A personal key of the same person shows what "like the person" means.
  describe.each([
    { rule: "without an access rule", path: "/live", publisher: live },
    { rule: "for all signed-in people", path: "/ruled/live", publisher: ruledLive },
  ])("the person's date of expiry in an app $rule", ({ path, publisher }) => {
    const expiresIn = async (person: string, seconds: number) => {
      const [row] = await sql<
        { at: Date }[]
      >`UPDATE auth.users SET account_expires = clock_timestamp() + ${seconds}::int * interval '1 second'
        WHERE id = ${person}::uuid RETURNING account_expires AS at`;
      wakeIdentityAccessChanged();
      if (!row) throw new Error("fixture");
      return row.at.getTime();
    };
    const publish = async (key: string, n: number) => {
      await publisher.publish(sql, { key, data: { n } });
      publisher.wake();
    };
    const connect = async () => {
      const person = await addPerson();
      const key = `thing-${++count}`;
      await share(key, { userId: person });
      const account = await addAccount(person);
      await addTo(key, account.id);
      const opened = {
        account: await open(account.headers, key, path),
        "personal key": await open(await addPersonalKey(person), key, path),
      };
      const states = Object.entries(opened).map(([name, { state }]) => ({ name, state }));
      await until(() => states.every(({ state }) => isReady(state)), "both subscriptions are ready");
      return { person, key, account, states, close: () => Object.values(opened).forEach(({ socket }) => socket.close()) };
    };
    const events = (state: { frames: string[] }) => state.frames.filter((frame) => frame === "event").length;

    test("set while the connections are open, it ends them at that time", async () => {
      const { person, key, account, states, close } = await connect();
      try {
        await expiresIn(person, 3_600);
        const deadline = await expiresIn(person, 3);
        // A connection that opens now reads the date itself.
        const later = await open(account.headers, key, path);
        states.push({ name: "opened with the date", state: later.state });
        await until(() => isReady(later.state), "the third subscription is ready");
        await publish(key, 1);
        await until(() => states.every(({ state }) => events(state) === 1), "the event before the end");
        await until(() => states.every(({ state }) => state.closed !== null), "the end of all connections");
        for (const { name, state } of states) {
          expect(state.closed?.code, name).toBe(1008);
          expect(state.closed?.at ?? 0, name).toBeGreaterThanOrEqual(deadline);
          expect(state.closed?.at ?? 0, name).toBeLessThan(deadline + 1_500);
        }
        expect((await get(account.headers, "/me")).status).toBe(401);
      } finally {
        close();
      }
    });

    test("moved to later, it does not end them at the old time", async () => {
      const person = await connect();
      try {
        const old = await expiresIn(person.person, 2);
        // A connection that opens now reads the first date itself.
        const reopened = await open(person.account.headers, person.key, path);
        const states = [...person.states, { name: "opened with the first date", state: reopened.state }];
        try {
          await until(() => isReady(reopened.state), "the third subscription is ready");
          await expiresIn(person.person, 3_600);
          await until(() => Date.now() > old + 500, "the old time has passed");
          await publish(person.key, 1);
          await until(() => states.every(({ state }) => events(state) === 1), "the event after the old time");
          for (const { name, state } of states) expect(state.closed, name).toBeNull();
        } finally {
          reopened.socket.close();
        }
      } finally {
        person.close();
      }
    });
  });

  test("it enters the apps for all signed-in people, and only where its person may enter", async () => {
    const [person, guest, administrator] = [await addPerson(), await addPerson("guest"), await addPerson("user", true)];
    const allowed = new Set<string>();
    const declaration = appAccess.resources({
      adapters: {
        thing: {
          hasAnyRight: async (subject) => allowed.has(subject.type === "user" ? subject.userId : subject.serviceAccountId),
        },
      },
    });
    const apps = {
      signedIn: { id: "own-signed-in", access: compileAppAccess(appAccess.signedIn()) },
      noGuests: { id: "own-no-guests", access: compileAppAccess(appAccess.noGuests()) },
      administrators: { id: "own-admins", access: compileAppAccess(appAccess.roles(["admin"])) },
      list: { id: "own-list", access: compileAppAccess(appAccess.grants()) },
      resources: { id: "own-resources", access: compileAppAccess(declaration) },
    };
    bindResourceAppAccess(apps.resources.id, declaration);
    await sql`INSERT INTO auth.app_access_state (app_id, configured_at) VALUES (${apps.list.id}, '2026-01-01T00:00:00Z')`;
    const enters = async (account: { headers: Record<string, string> }) => {
      const authority = await authorityOf(account.headers);
      const entries = await Promise.all(
        Object.entries(apps).map(async ([name, entry]) => [name, await canUseApp(authority, entry)] as const),
      );
      return entries.flatMap(([name, enter]) => (enter ? [name] : []));
    };
    const [ofPerson, ofGuest, ofAdministrator] = [await addAccount(person), await addAccount(guest), await addAccount(administrator)];
    expect(await enters(ofPerson)).toEqual(["signedIn", "noGuests"]);
    expect(await enters(ofGuest)).toEqual(["signedIn"]);
    expect(await enters(ofAdministrator)).toEqual(["signedIn", "noGuests"]);

    // An app that asks its objects: a right of the account alone does not open it.
    allowed.add(ofPerson.id);
    expect(await enters(ofPerson)).toEqual(["signedIn", "noGuests"]);
    allowed.add(person);
    expect(await enters(ofPerson)).toEqual(["signedIn", "noGuests", "resources"]);

    // An app with a list: the person manages the list and adds the account.
    const manages = await share("own-list", { userId: person });
    await addTo("own-list", ofPerson.id, "read");
    for (const id of things.get("own-list") ?? [])
      await sql`INSERT INTO auth.app_access (app_id, access_id) VALUES (${apps.list.id}, ${id}::uuid)`;
    expect(await enters(ofPerson)).toContain("list");
    expect(await enters(ofAdministrator)).not.toContain("list");
    await sql`UPDATE auth.access SET permission = 'read' WHERE id = ${manages}::uuid`;
    expect(await enters(ofPerson)).not.toContain("list");
  });

  test("a key without scopes sets no limit, and the account still has only what its person gave it and may give", async () => {
    const [person, guest] = [await addPerson(), await addPerson("guest")];
    const [shared, foreign, everyone] = [`thing-${++count}`, `thing-${++count}`, `thing-${++count}`];
    const manages = await share(shared, { userId: person });
    await share(foreign, { userId: person });
    await share(everyone, {});
    const account = await addAccount(person, "Without scopes");
    await addTo(shared, account.id);

    const authority = await authorityOf(account.headers);
    expect(seen?.caller).toMatchObject({ person: null, credential: { kind: "api_key", scopes: null } });
    expect(actorCredentialScopeCeiling(authority, APP)).toBe("admin");
    const rule = grantRule({ name: "ownaccounttest.thing", canonicalize: (id) => id, accessIds: (id) => things.get(id) ?? [] });
    const levels = async () => {
      const permissions = createPermissionContext(authority, { app: APP });
      return Promise.all([shared, foreign, everyone].map((key) => permissions.level(rule, key)));
    };
    expect(await levels()).toEqual(["write", "none", "read"]);
    // An empty list is not the same as no scopes: the key opens nothing, although the account has its permission.
    const limited = await addAgent([]);
    await addTo(shared, limited.id);
    const empty = await authorityOf(limited.headers);
    expect(seen?.caller).toMatchObject({ person: null, credential: { kind: "api_key", scopes: [] } });
    expect(actorCredentialScopeCeiling(empty, APP)).toBe("none");
    const nothing = createPermissionContext(empty, { app: APP });
    expect(await Promise.all([shared, everyone].map((key) => nothing.level(rule, key)))).toEqual(["none", "none"]);
    expect((await get(account.headers, "/mine")).status).toBe(403);

    const noGuests = { id: "own-no-guests", access: compileAppAccess(appAccess.noGuests()) };
    const administrators = { id: "own-admins", access: compileAppAccess(appAccess.roles(["admin"])) };
    const ofGuest = await authorityOf((await addAccount(guest, "Without scopes of a guest")).headers);
    expect(await Promise.all([noGuests, administrators].map((entry) => canUseApp(authority, entry)))).toEqual([true, false]);
    expect(await canUseApp(ofGuest, noGuests)).toBe(false);

    const { socket, state } = await open(account.headers, shared, "/ruled/live");
    const { socket: publicSocket, state: publicState } = await open(account.headers, everyone, "/ruled/live");
    const event = async (key: string, n: number) => {
      await ruledLive.publish(sql, { key, data: { n } });
      ruledLive.wake();
    };
    const events = (of: typeof state) => of.frames.filter((frame) => frame === "event").length;
    try {
      await until(() => isReady(state) && isReady(publicState), "both subscriptions are ready");
      // A check that finds the same sign-in keeps the connection.
      wakeIdentityAccessChanged();
      await event(shared, 1);
      await until(() => events(state) === 1, "the event after the repeated check");
      expect(state.closed).toBeNull();

      // The person no longer manages the object, so the entry of the account rests. What is public stays open.
      await sql`UPDATE auth.access SET permission = 'write' WHERE id = ${manages}::uuid`;
      wakeIdentityAccessChanged();
      expect(await levels()).toEqual(["none", "none", "read"]);
      expect((await get(account.headers, `/things/${shared}`)).status).toBe(404);
      expect(await get(account.headers, `/things/${everyone}`)).toEqual({ status: 200, text: JSON.stringify({ level: "read" }) });
      await until(() => state.frames.includes("revoked"), "the entry rests");
      await event(everyone, 1);
      await until(() => events(publicState) === 1, "the event of the public object");

      await sql`UPDATE auth.users SET status = 'locked' WHERE id = ${person}::uuid`;
      wakeIdentityAccessChanged();
      expect((await get(account.headers, `/things/${everyone}`)).status).toBe(401);
      await until(() => state.closed !== null && publicState.closed !== null, "the person is locked");
      expect([state.closed?.code, publicState.closed?.code]).toEqual([1008, 1008]);
    } finally {
      socket.close();
      publicSocket.close();
    }
  });

  test("an open connection ends when a key without scopes gets a limit", async () => {
    const person = await addPerson();
    const key = `thing-${++count}`;
    await share(key, { userId: person });
    const account = await addAgent(null);
    await addTo(key, account.id);
    const { socket, state } = await open(account.headers, key, "/ruled/live");
    try {
      await until(() => isReady(state), "the subscription is ready");
      await sql`UPDATE auth.service_account_credentials SET scopes = '{}' WHERE id = ${account.keyId}::uuid`;
      wakeIdentityAccessChanged();
      await until(() => state.closed !== null, "the key has a limit");
      expect(state.closed?.code).toBe(1008);
    } finally {
      socket.close();
    }
  });

  test("nobody finds the account of another person, over the route and the shared function", async () => {
    const [mia, administrator, guest] = [await addPerson(), await addPerson("user", true), await addPerson("guest")];
    const name = `Findable ${crypto.randomUUID()}`;
    const account = await addAccount(mia, name);
    const ofGuest = await addAccount(guest, `${name} of a guest`);
    const Answer = z.object({
      items: z.array(
        z.object({ serviceAccount: z.object({ id: z.string(), serviceAccountOwner: z.string(), serviceAccountAccess: z.string() }) }),
      ),
      pagination: z.object({ total: z.number() }),
    });
    const queries: Record<string, URLSearchParams> = {
      "part of the name": new URLSearchParams({ search: name.slice(0, 20) }),
      "the exact name": new URLSearchParams({ search: name }),
      "the id": new URLSearchParams({ service_account_ids: account.id }),
      "the name and the id": new URLSearchParams({ search: name, service_account_ids: account.id, service_account_status: "active" }),
    };
    const searches = async (person: string) => {
      const headers = {
        cookie: `session_token=${await createTestSession(person)}`,
        "sec-fetch-mode": "cors",
        "sec-fetch-site": "same-origin",
      };
      const found: Record<string, unknown> = {};
      for (const [label, query] of Object.entries(queries)) {
        query.set("kinds", "service_account");
        const answer = await get(headers, `/accounts/entities?${query}`);
        expect(answer.status, label).toBe(200);
        const { items, pagination } = Answer.parse(JSON.parse(answer.text));
        found[label] = {
          ids: items.map((item) => item.serviceAccount.id),
          whose: items.map(({ serviceAccount }) => [serviceAccount.serviceAccountOwner, serviceAccount.serviceAccountAccess]),
          total: pagination.total,
        };
      }
      return found;
    };
    const everywhere = (value: unknown) => Object.fromEntries(Object.keys(queries).map((label) => [label, value]));
    expect(await searches(mia)).toEqual(everywhere({ ids: [account.id], whose: [["person", "own"]], total: 1 }));
    expect(await searches(administrator)).toEqual(everywhere({ ids: [], whose: [], total: 0 }));
    // A guest finds only the own one, which has another id.
    expect(await searches(guest)).toMatchObject({ "part of the name": { ids: [ofGuest.id], total: 1 }, "the id": { ids: [], total: 0 } });

    const listed = async (userId: string, roles: string[]) =>
      (
        await accountsAppService.entity.list({
          actor: { userId, uid: "fixture", roles, provider: "local" },
          search: name,
          kinds: ["service_account"],
        })
      ).total;
    expect(await listed(mia, ["user"])).toBe(1);
    expect(await listed(administrator, ["user", "admin"])).toBe(0);
    // Also not in the overview of all keys, which only an administrator reads.
    expect((await serviceAccountCredentials.listOverview({ filter: { search: name } })).total).toBe(0);
    // The account itself searches as a program and may not search at all.
    expect((await get(account.headers, `/accounts/entities?search=${encodeURIComponent(name)}`)).status).toBe(403);
  });
});
