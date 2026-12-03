import { sql } from "@k2b/cloud";
import { codeAccountPresenter } from "@k2b/cloud/server";

/**
 * Who did something in a base or whom a person field names, as the engine stores it: `account:<user id>`,
 * `service_account:<id>` or `group:<group id>` (only person fields name groups).
 */
export type V2Person = {
  id: string;
  name: string;
  /** A person, a Code account (it acts for a Code page), another machine account, or a group. */
  kind: "user" | "code" | "service_account" | "group";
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
  const groups = all
    .filter((id) => id.startsWith("group:"))
    .map((id) => id.slice(6))
    .filter((id) => UUID.test(id));
  const found = new Map<string, V2Person>();
  if (users.length || accounts.length || groups.length) {
    const rows = await sql<
      {
        id: string;
        name: string | null;
        kind: string;
        avatar_hash: string | null;
        account_name: string | null;
        title: string | null;
        status: string | null;
      }[]
    >`
      SELECT 'account:' || id::text AS id, coalesce(nullif(display_name, ''), uid) AS name, 'user' AS kind, avatar_hash,
        NULL AS account_name, NULL AS title, NULL AS status
      FROM auth.users WHERE id = ANY(${users}::uuid[])
      UNION ALL
      SELECT 'service_account:' || id::text AS id, coalesce(nullif(title, ''), name) AS name, kind, NULL AS avatar_hash,
        name AS account_name, title, status
      FROM auth.service_accounts WHERE id = ANY(${accounts}::uuid[])
      UNION ALL
      SELECT 'group:' || id::text AS id, name, 'group' AS kind, NULL AS avatar_hash, NULL AS account_name, NULL AS title, NULL AS status
      FROM auth.groups WHERE id = ANY(${groups}::uuid[])`;
    // A Code account is named as the platform names it to someone who does not manage its owner: never by a title
    // that could name a resource the viewer cannot see.
    const presentCode = codeAccountPresenter({});
    for (const row of rows)
      found.set(row.id, {
        id: row.id,
        name:
          row.kind === "code"
            ? (await presentCode({ name: row.account_name ?? "", title: row.title, status: row.status ?? undefined })).displayName
            : (row.name ?? row.id),
        kind: row.kind === "user" || row.kind === "group" || row.kind === "code" ? row.kind : "service_account",
        ...(row.avatar_hash ? { avatarHash: row.avatar_hash } : {}),
      });
  }
  // Someone Cloud no longer knows keeps their id; the screens word them as deleted.
  for (const id of all)
    if (!found.has(id))
      found.set(id, { id, name: id, kind: id.startsWith("account:") ? "user" : id.startsWith("group:") ? "group" : "service_account" });
  return found;
}
