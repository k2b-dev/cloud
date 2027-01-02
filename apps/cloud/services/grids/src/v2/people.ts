import { sql } from "@k2b/cloud";
import {
  type AccessSubject,
  codeAccountPresenter,
  type RequestAuthority,
  requestCaller,
  resolveHistoryActors,
  serviceAccountOwnerWordSql,
} from "@k2b/cloud/server";
import { serviceAccounts } from "@k2b/cloud/services";
import type { SQL } from "bun";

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

/** A request, or a stored destruction job, which has no sign-in and names the account that runs it. */
type Acting = { authority: RequestAuthority } | { destruction: true; actorId: string };

/** The account that acts, as the engine stores it, independent of whose grants authorize it. */
export const actorIdOf = (caller: Acting): string => {
  if ("destruction" in caller) return caller.actorId;
  const { account } = requestCaller(caller.authority);
  return `${account.kind === "person" ? "account" : account.kind}:${account.id}`;
};

/** The person whose rights apply, for an audit entry. The acting account is stored with it by the platform. */
export const personIdOf = ({ accessSubject }: { accessSubject: AccessSubject }) =>
  accessSubject.type === "user" ? accessSubject.userId : undefined;

const storedActor = (caller: Acting) => {
  const [prefix = "", id = ""] = actorIdOf(caller).split(":");
  return { kind: prefix === "account" ? "user" : prefix, id };
};

/** The acting service account, as the audit entries of Grids name it. */
export const accountInAudit = (caller: Acting) => {
  const { kind, id } = storedActor(caller);
  return kind === "service_account" ? { serviceAccountId: id } : {};
};

/** Every identity whose things this caller may treat as its own: a person and the programs with all their rights share them. */
export const ownActorIds = async (caller: Acting, db?: SQL): Promise<string[]> =>
  (await serviceAccounts.ownActors(storedActor(caller), db)).map((own) => `${own.kind === "user" ? "account" : own.kind}:${own.id}`);

/** {@link ownActorIds} as a text array inside a query, which saves its statement: `owner = ANY(${ownActorIdsSql(caller)})`. */
export const ownActorIdsSql = (caller: Acting) =>
  sql`ARRAY(SELECT CASE own.kind WHEN 'user' THEN 'account' ELSE own.kind END || ':' || own.id
    FROM ${serviceAccounts.ownActorsSql(storedActor(caller))} own)`;

export type PersonRow = {
  id: string;
  name: string | null;
  kind: V2Person["kind"];
  avatar_hash: string | null;
  account_name: string | null;
  title: string | null;
  status: string | null;
};

/** Composable directory read, shared by ordinary people lookups and the trash read's status projection. */
export function selectPeople(ids: Iterable<string>) {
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
  if (!users.length && !accounts.length && !groups.length) return null;
  return sql<PersonRow[]>`
      SELECT 'account:' || id::text AS id, coalesce(nullif(display_name, ''), uid) AS name, 'user' AS kind, avatar_hash,
        NULL AS account_name, NULL AS title, NULL AS status
      FROM auth.users WHERE id = ANY(${users}::uuid[])
      UNION ALL
      SELECT 'service_account:' || id::text AS id, coalesce(nullif(title, ''), name) AS name,
        CASE WHEN ${serviceAccountOwnerWordSql(sql`account`)} = 'code' THEN 'code' ELSE 'service_account' END AS kind, NULL AS avatar_hash,
        name AS account_name, title, status
      FROM auth.service_accounts account WHERE id = ANY(${accounts}::uuid[])
      UNION ALL
      SELECT 'group:' || id::text AS id, name, 'group' AS kind, NULL AS avatar_hash, NULL AS account_name, NULL AS title, NULL AS status
      FROM auth.groups WHERE id = ANY(${groups}::uuid[])`;
}

/** Keep Code-account presentation and missing-person fallbacks identical for composed and ordinary reads. */
export async function resolvePeople(ids: Iterable<string>, rows: PersonRow[]): Promise<Map<string, V2Person>> {
  const found = new Map<string, V2Person>();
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
      kind: row.kind,
      ...(row.avatar_hash ? { avatarHash: row.avatar_hash } : {}),
    });
  // A deleted service account keeps its name.
  const gone = [...new Set(ids)].filter((id) => !found.has(id) && id.startsWith("service_account:") && UUID.test(id.slice(16)));
  const kept = gone.length
    ? await resolveHistoryActors(gone.map((id) => ({ account: { kind: "service_account" as const, id: id.slice(16) } })))
    : [];
  for (const [n, id] of gone.entries()) {
    const name = kept[n]?.account?.name;
    if (name) found.set(id, { id, name, kind: "service_account" });
  }
  // Someone Cloud no longer knows keeps their id; the screens word them as deleted.
  for (const id of ids)
    if (!found.has(id))
      found.set(id, { id, name: id, kind: id.startsWith("account:") ? "user" : id.startsWith("group:") ? "group" : "service_account" });
  return found;
}

/** Names of the given actor ids in one statement; an id Cloud no longer knows stays as itself. */
export async function people(ids: Iterable<string>): Promise<Map<string, V2Person>> {
  const all = [...new Set(ids)];
  const query = selectPeople(all);
  return resolvePeople(all, query ? await query : []);
}
