import { sql } from "@k2b/cloud";

/** Who did something in a base, as the engine stores it: `account:<user id>` or `service_account:<id>`. */
export type V2Person = {
  id: string;
  name: string;
  /** A person, a Code account (it acts for a Code page), or another machine account. */
  kind: "user" | "code" | "service_account";
  /** The person's avatar version, for the avatar URL; absent without an uploaded picture. */
  avatarHash?: string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The engine's actor id for a request: the person, or the machine account acting on its own. */
export const actorIdOf = (subject: { type: "user"; userId: string } | { type: "service_account"; serviceAccountId: string }) =>
  subject.type === "user" ? `account:${subject.userId}` : `service_account:${subject.serviceAccountId}`;

/** Names of the given actor ids in one statement; an id Cloud no longer knows stays as itself. */
export async function people(ids: Iterable<string>): Promise<Map<string, V2Person>> {
  const all = [...new Set(ids)];
  const users = all
    .filter((id) => id.startsWith("account:"))
    .map((id) => id.slice(8))
    .filter((id) => UUID.test(id));
  const accounts = all
    .filter((id) => id.startsWith("service_account:"))
    .map((id) => id.slice(16))
    .filter((id) => UUID.test(id));
  const found = new Map<string, V2Person>();
  if (users.length || accounts.length) {
    const rows = await sql<{ id: string; name: string | null; kind: string; avatar_hash: string | null }[]>`
      SELECT 'account:' || id::text AS id, coalesce(nullif(display_name, ''), uid) AS name, 'user' AS kind, avatar_hash
      FROM auth.users WHERE id = ANY(${users}::uuid[])
      UNION ALL
      SELECT 'service_account:' || id::text AS id, coalesce(nullif(title, ''), name) AS name, kind, NULL AS avatar_hash
      FROM auth.service_accounts WHERE id = ANY(${accounts}::uuid[])`;
    for (const row of rows)
      found.set(row.id, {
        id: row.id,
        name: row.name ?? row.id,
        kind: row.kind === "user" ? "user" : row.kind === "code" ? "code" : "service_account",
        ...(row.avatar_hash ? { avatarHash: row.avatar_hash } : {}),
      });
  }
  for (const id of all) if (!found.has(id)) found.set(id, { id, name: id, kind: id.startsWith("account:") ? "user" : "service_account" });
  return found;
}
