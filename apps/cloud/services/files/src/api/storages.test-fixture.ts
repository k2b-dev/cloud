import { sql } from "@k2b/cloud";
import type { AuthContext, PermissionLevel, Principal } from "@k2b/cloud/server";
import { requireAppAccess } from "@k2b/cloud/server/middleware/app-access";
import { serviceAccountCredentials } from "@k2b/cloud/services";
import { createTestSession } from "@k2b/cloud/services/session/session.test-fixture";
import { Hono } from "hono";
import { uniqueCallerAddress } from "../../../../../../scripts/fixtures/caller-address";
import { app } from "../config";
import api from ".";

/** The API behind the application's own access rule, as in the running application. */
const server = new Hono<AuthContext>()
  .use(requireAppAccess(app.meta, async () => new Response("denied", { status: 403 })))
  .route("/api/files", api);

export type Caller = { id: string; name: string; principal: Principal; headers: Record<string, string> };
export type Level = Exclude<PermissionLevel, "none">;
type Answer = { status: number; body: any };

const unique = () => crypto.randomUUID().slice(0, 8);

export const send = async (caller: Caller, method: string, path: string, body?: unknown): Promise<Answer> => {
  const response = await server.request(`https://cloud.example.test/api/files${path}`, {
    method,
    headers: {
      "x-forwarded-for": uniqueCallerAddress(),
      ...caller.headers,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text };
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

/** A service account with permissions of its own, or a key bound to one storage. */
export const createAccount = async (scopes = ["read", "write", "admin"], boundTo: string | null = null): Promise<Caller> => {
  const name = `Helper ${unique()}`;
  const [row] = await sql<{ id: string }[]>`
    INSERT INTO auth.service_accounts (name, kind, app_id, resource_type, resource_id)
    VALUES (${name}, ${boundTo ? "resource_bound" : "standalone"}, ${boundTo && "files"}, ${boundTo && "storage"}, ${boundTo}) RETURNING id`;
  const id = row!.id;
  return { id, name, principal: { type: "service_account", serviceAccountId: id }, headers: await bearer(id, scopes) };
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
