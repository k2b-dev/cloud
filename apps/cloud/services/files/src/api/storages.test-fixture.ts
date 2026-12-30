import { sql } from "@k2b/cloud";
import { type AuthContext, auth, type PermissionLevel, type Principal, REQUEST_IDLE_TIMEOUT_SECONDS } from "@k2b/cloud/server";
import { requireAppAccess } from "@k2b/cloud/server/middleware/app-access";
import { accounts, serviceAccountCredentials, toPgTextArray } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { app } from "../config";
import { callerOf, type StorageCaller } from "../permissions";
import api from ".";

/** The API behind the application's own access rule, as in the running application. */
const server = new Hono<AuthContext>()
  .use(requireAppAccess(app.meta, async () => new Response("denied", { status: 403 })))
  .route("/api/files", api);

/** The same behind a real HTTP server with the idle limit of a running application, for tests of connections. */
export const listen = () =>
  Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: REQUEST_IDLE_TIMEOUT_SECONDS,
    fetch: (incoming, connection) => server.fetch(incoming, connection),
  });

export type Caller = { id: string; name: string; principal: Principal; headers: Record<string, string> };
export type Level = Exclude<PermissionLevel, "none">;
type Answer = { status: number; body: any };

const unique = () => crypto.randomUUID().slice(0, 8);

/** A request as it is, for tests that look at headers and bytes. `connection` stands for the server that answers it. */
export const request = async (caller: Caller, path: string, init: RequestInit = {}, connection?: object): Promise<Response> =>
  server.request(
    `https://cloud.example.test/api/files${path}`,
    { ...init, headers: { "x-forwarded-for": uniqueCallerAddress(), ...caller.headers, ...Object.fromEntries(new Headers(init.headers)) } },
    connection,
  );

/** Sends bytes as they are, and everything else as JSON. */
export const send = async (caller: Caller, method: string, path: string, body?: unknown): Promise<Answer> => {
  const response = await request(caller, path, {
    method,
    ...(body === undefined
      ? {}
      : body instanceof Uint8Array
        ? { body: new Blob([new Uint8Array(body)]), headers: { "content-type": "application/octet-stream" } }
        : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }),
  });
  const text = await response.text();
  return { status: response.status, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text };
};

/** What the application knows about a caller, to ask a service without the routes in front of it. */
export const identify = async (caller: Caller): Promise<StorageCaller> => {
  let known: StorageCaller | undefined;
  const probe = new Hono<AuthContext>().use(auth.requireRole("authenticated")).get("/", (c) => {
    known = callerOf(c);
    return c.body(null, 204);
  });
  await probe.request("https://cloud.example.test/", { headers: { "x-forwarded-for": uniqueCallerAddress(), ...caller.headers } });
  if (!known) throw new Error(`${caller.name} is not signed in`);
  return known;
};

export const createPerson = async (name = "Mara Lind", options: { admin?: boolean } = {}): Promise<Caller> => {
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.users (uid, provider, profile, display_name, is_admin)
    VALUES (${`person-${unique()}`}, 'local', 'user', ${name}, ${options.admin === true}) RETURNING id`;
  const id = row!.id;
  return { id, name, principal: { type: "user", userId: id }, headers: { cookie: `session_token=${await createTestSession(id)}` } };
};

const bearer = async (serviceAccountId: string, scopes: string[]) => {
  const created = await serviceAccountCredentials.createApiToken({ serviceAccountId, name: `test ${unique()}`, scopes });
  if (!created.ok) throw new Error(created.error.message);
  return { authorization: `Bearer ${created.data.token}` };
};

/** A service account with permissions of its own, or a key bound to one storage. With `null` it has no key at first. */
export const createAccount = async (
  scopes: string[] | null = ["read", "write", "admin"],
  boundTo: string | null = null,
): Promise<Caller> => {
  const name = `Helper ${unique()}`;
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
    VALUES (${name}, ${boundTo ? "resource_bound" : "standalone"}, ${boundTo && "files"}, ${boundTo && "storage"}, ${boundTo}) RETURNING id`;
  const id = row!.id;
  return { id, name, principal: { type: "service_account", serviceAccountId: id }, headers: scopes ? await bearer(id, scopes) : {} };
};

/** Gives an account another key and signs in with it. */
export const addKey = async (account: Caller, scopes: string[]): Promise<void> => {
  account.headers = await bearer(account.id, scopes);
};

/** Gives an account a key that is only for AI models. */
export const addModelsKey = async (account: Caller): Promise<void> => {
  const actor = await accounts.users.get({ id: (await createPerson("Ada Admin", { admin: true })).id });
  if (!actor) throw new Error("The administrator is gone");
  const created = await serviceAccountCredentials.createStandaloneApiToken({
    serviceAccountId: account.id,
    actor,
    name: `models ${unique()}`,
    access: "models",
  });
  if (!created.ok) throw new Error(created.error.message);
  account.headers = { authorization: `Bearer ${created.data.token}` };
};

/**
 * Makes an account an OAuth client and signs in as one, at the real token endpoint. A client that gets no token there
 * keeps an empty hand.
 */
export const addClient = async (account: Caller, scopes: string[], kind: "secret" | "public" | "no secret" = "secret"): Promise<void> => {
  const secret = crypto.randomUUID();
  const [client] = await sql<{ client_id: string }[]>`
    INSERT INTO oauth.clients (name, redirect_uris, scopes, service_account_id, is_public, client_secret_hash)
    VALUES (${`Client ${unique()}`}, '{}', ${toPgTextArray(scopes)}::text[], ${account.id}::uuid, ${kind === "public"},
      ${kind === "no secret" ? null : await Bun.password.hash(secret)}) RETURNING client_id`;
  const answer = await fetch(`${process.env.CLOUD_OAUTH_JWKS_ORIGIN}/oauth/token`, {
    method: "POST",
    headers: { "x-forwarded-for": uniqueCallerAddress() },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: client!.client_id, client_secret: secret }),
  });
  account.headers = answer.ok ? { authorization: `Bearer ${((await answer.json()) as { access_token: string }).access_token}` } : {};
};

/** A key that works on behalf of a person. */
export const createDelegate = async (person: Caller, scopes = ["read", "write", "admin"]): Promise<Caller> => {
  // A person has one such account for all their keys.
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.service_accounts (name, kind, delegated_user_id)
    VALUES (${`Key ${unique()}`}, 'user_delegated', ${person.id}::uuid)
    ON CONFLICT (delegated_user_id) WHERE kind = 'user_delegated' AND delegated_user_id IS NOT NULL DO UPDATE SET name = EXCLUDED.name RETURNING id`;
  return { ...person, headers: await bearer(row!.id, scopes) };
};

export const createGroup = async (members: readonly Caller[], parent?: string): Promise<{ id: string; principal: Principal }> => {
  const name = `team-${unique()}`;
  const [row] = await sql<{ id: string }[]>`INSERT INTO auth.groups (cn, name, provider) VALUES (${name}, ${name}, 'local') RETURNING id`;
  const id = row!.id;
  for (const member of members) await sql`INSERT INTO auth.user_groups_v2 (user_id, group_id) VALUES (${member.id}::uuid, ${id}::uuid)`;
  if (parent) await sql`INSERT INTO auth.group_groups_v2 (parent_group_id, child_group_id) VALUES (${parent}::uuid, ${id}::uuid)`;
  return { id, principal: { type: "group", groupId: id } };
};

/** One of each kind that a storage can be shared with, and who acts through it. */
export const kinds: Record<string, () => Promise<{ principal: Principal; actor: Caller }>> = {
  person: async () => {
    const actor = await createPerson();
    return { principal: actor.principal, actor };
  },
  group: async () => {
    const actor = await createPerson();
    return { principal: (await createGroup([actor])).principal, actor };
  },
  "service account": async () => {
    const actor = await createAccount();
    return { principal: actor.principal, actor };
  },
};

/** The same account or group, with its ID the way some programs write one. */
export const inUpperCase = (principal: Principal) =>
  Object.fromEntries(Object.entries(principal).map(([key, value]) => [key, key === "type" ? value : value.toUpperCase()]));

/** Each way in which an entry stays while nobody can act through it. */
export const deadEntries: Record<string, () => Promise<{ principal: Principal; end: () => Promise<unknown> }>> = {
  "a group without members": async () => {
    const member = await createPerson();
    const { id, principal } = await createGroup([member]);
    return { principal, end: () => sql`DELETE FROM auth.user_groups_v2 WHERE group_id = ${id}::uuid` };
  },
  "a group whose only member is locked": async () => {
    const member = await createPerson();
    return { principal: (await createGroup([member])).principal, end: () => lockPerson(member) };
  },
  "a locked person": async () => {
    const person = await createPerson();
    return { principal: person.principal, end: () => lockPerson(person) };
  },
  "a person whose account ended": async () => {
    const person = await createPerson();
    return { principal: person.principal, end: () => expirePerson(person) };
  },
  "a disabled service account": async () => {
    const { id, principal } = await createAccount();
    return { principal, end: () => sql`UPDATE auth.service_accounts SET status = 'disabled' WHERE id = ${id}::uuid` };
  },
  "a service account whose key has run out": async () => {
    const account = await createAccount();
    return { principal: account.principal, end: () => expireKeys(account) };
  },
  "a service account whose key was withdrawn": async () => {
    const { id, principal } = await createAccount();
    return {
      principal,
      end: () => sql`
        UPDATE auth.service_account_credentials SET status = 'revoked', revoked_at = now() WHERE service_account_id = ${id}::uuid`,
    };
  },
  "a service account whose key may not manage": async () => {
    const { id, principal } = await createAccount();
    return {
      principal,
      end: () => sql`UPDATE auth.service_account_credentials SET scopes = '{read,write}' WHERE service_account_id = ${id}::uuid`,
    };
  },
  "a group whose only member is a service account without a valid key": async () => {
    const account = await createAccount();
    const { id, principal } = await createGroup([]);
    await sql`INSERT INTO auth.service_account_groups (service_account_id, group_id) VALUES (${account.id}::uuid, ${id}::uuid)`;
    return { principal, end: () => expireKeys(account) };
  },
};
export const expireKeys = (account: Caller) =>
  sql`UPDATE auth.service_account_credentials SET expires_at = now() - interval '1 day' WHERE service_account_id = ${account.id}::uuid`;
/** Runs a request while somebody else changes the account of a person, which lets go of every change of an access list. */
export const whileChanging = async <T>(person: Caller, run: () => Promise<T>): Promise<T> => {
  const other = await sql.reserve();
  try {
    await other`BEGIN`;
    await other`SELECT 1 FROM auth.users WHERE id = ${person.id}::uuid FOR UPDATE`;
    return await run();
  } finally {
    await other`ROLLBACK`;
    other.release();
  }
};
export const lockPerson = (person: Caller) => sql`UPDATE auth.users SET status = 'locked' WHERE id = ${person.id}::uuid`;
export const expirePerson = (person: Caller) =>
  sql`UPDATE auth.users SET account_expires = now() - interval '1 day' WHERE id = ${person.id}::uuid`;

/** Creates a storage through the API, shared by its creator with the given accounts and groups. */
export const createStorageOf = async (
  creator: Caller,
  shared: readonly { principal: Principal; permission: Level }[] = [],
  name = "Shared work",
): Promise<{ id: string; entries: string[] }> => {
  const created = await send(creator, "POST", "/storages", { name });
  if (created.status !== 201) throw new Error(`Creating a storage failed: ${JSON.stringify(created)}`);
  const entries: string[] = [];
  for (const entry of shared) {
    const granted = await send(creator, "POST", `/storages/${created.body.id}/access`, entry);
    if (granted.status !== 201) throw new Error(`Sharing a storage failed: ${JSON.stringify(granted)}`);
    entries.push(granted.body.id);
  }
  return { id: created.body.id, entries };
};

export const accessOf = async (storageId: string) => [
  ...(await sql<{ id: string; user_id: string | null; group_id: string | null; service_account_id: string | null; permission: string }[]>`
    SELECT entry.id, entry.user_id, entry.group_id, entry.service_account_id, entry.permission
    FROM files.storage_access link JOIN auth.access entry ON entry.id = link.access_id
    WHERE link.storage_id = ${storageId}::uuid ORDER BY entry.created_at, entry.id`),
];

export const entryOf = async (storageId: string, caller: Caller): Promise<string> => {
  const entry = (await accessOf(storageId)).find((row) => row.user_id === caller.id || row.service_account_id === caller.id);
  if (!entry) throw new Error(`${caller.name} has no entry of their own`);
  return entry.id;
};

export const activityOf = async (storageId: string) => [
  ...(await sql<
    {
      operation_id: string;
      actor_type: string | null;
      actor_id: string | null;
      actor_name: string | null;
      action: string;
      before: any;
      after: any;
    }[]
  >`
    SELECT operation_id, actor_type, actor_id, actor_name, action, before, after
    FROM files.activity WHERE storage_id = ${storageId}::uuid ORDER BY id`),
];

/** Entries of the shared access list that these tests made and that no storage uses any more. */
export const leftovers = async (): Promise<number> => {
  const [row] = await sql<{ count: number }[]>`
    SELECT COUNT(*)::int AS count FROM auth.access entry
    LEFT JOIN auth.users person ON person.id = entry.user_id
    LEFT JOIN auth.groups team ON team.id = entry.group_id
    LEFT JOIN auth.service_accounts account ON account.id = entry.service_account_id
    WHERE (person.uid LIKE 'person-%' OR team.cn LIKE 'team-%' OR account.name LIKE 'Helper %')
      AND NOT EXISTS (SELECT 1 FROM files.storage_access link WHERE link.access_id = entry.id)`;
  return row!.count;
};

/** Deletes an account the way every account deletion does. */
export const deletePerson = (person: Caller) => sql`DELETE FROM auth.users WHERE id = ${person.id}::uuid`;
