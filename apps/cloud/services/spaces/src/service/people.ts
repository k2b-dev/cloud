import { sql } from "@k2b/cloud";
import type { ServiceAccountKind, ServiceAccountOwnerWord } from "@k2b/cloud/contracts";
import {
  type AccessSubject,
  type RequestAuthority,
  requestCaller,
  resolveHistoryActors,
  serviceAccountOwnerWordSql,
} from "@k2b/cloud/server";
import { serviceAccounts, toPgUuidArray } from "@k2b/cloud/services";
import { historyActorLabel } from "@k2b/cloud/shared";
import { i18n } from "@k2b/stdlib";
import type { SQL, SQLQuery } from "bun";

/** An account as Spaces stores it with a change, a comment, a reaction and a claim: what it is and its ID, never its name. */
export type SpaceAccount = { kind: "user" | "service_account"; id: string };

/**
 * Whose lists, comments and reactions a request reads and changes, and the language of the names in them: the person, in
 * the browser and through every program with all their rights, or an account with rights of its own.
 */
export type SpaceReader = SpaceAccount & { locale: string };

/** The account of a subject, where nobody reads a name. */
export const accountOf = (subject: AccessSubject): SpaceAccount =>
  subject.type === "user" ? { kind: "user", id: subject.userId } : { kind: "service_account", id: subject.serviceAccountId };

export const readerOf = (subject: AccessSubject, locale: string): SpaceReader => ({ ...accountOf(subject), locale });

/** Whose access entries count for this reader. */
export const subjectOf = (reader: SpaceAccount): AccessSubject =>
  reader.kind === "user" ? { type: "user", userId: reader.id } : { type: "service_account", serviceAccountId: reader.id };

/** The account that acts: the person in the browser, or the service account of a program. */
export const actingAccount = (authority: RequestAuthority): SpaceAccount => {
  const { account } = requestCaller(authority);
  return { kind: account.kind === "person" ? "user" : "service_account", id: account.id };
};

/** Whose account a service account is, as every answer says it beside the name. Empty for a person. */
export type AccountOwner = { serviceAccountOwner?: ServiceAccountOwnerWord | null; serviceAccountKind?: ServiceAccountKind | null };

/** The columns of {@link AccountOwner} for the row `account` of `auth.service_accounts`. */
export const accountOwnerSql = (account: SQLQuery) =>
  sql`${serviceAccountOwnerWordSql(account)} AS "serviceAccountOwner", ${account}.kind AS "serviceAccountKind"`;

/**
 * The fields of {@link AccountOwner} for an answer, and the only place that reads the older `serviceAccountKind`. It stays
 * in the answers until the next major version.
 */
export const accountOwner = ({ serviceAccountOwner, serviceAccountKind }: AccountOwner) => ({
  ...(serviceAccountOwner ? { serviceAccountOwner } : {}),
  ...(serviceAccountKind ? { serviceAccountKind } : {}),
});

/** Whom an account works for: the person whose rights it uses, or the account itself. */
export const holderOf = async (account: SpaceAccount, db: SQL = sql): Promise<SpaceAccount> => {
  if (account.kind === "user") return account;
  const [holder] = await serviceAccounts.ownActors(account, db);
  return holder.kind === "user" ? { kind: "user", id: holder.id } : account;
};

/** {@link holderOf} for a list, in one statement and in its order. */
export const holdersOf = async (accounts: readonly (SpaceAccount | null)[], db: SQL = sql): Promise<(SpaceAccount | null)[]> => {
  const programs = accounts.flatMap((account) => (account?.kind === "service_account" ? [account.id] : []));
  if (programs.length === 0) return [...accounts];
  const rows = await db<{ id: string; holder: SpaceAccount }[]>`
    SELECT listed.id, jsonb_build_object('kind', holder.kind, 'id', holder.id) AS holder
    FROM unnest(${toPgUuidArray([...new Set(programs)])}::uuid[]) AS listed(id)
    CROSS JOIN ${holderSql(sql`'service_account'::text`, sql`listed.id`)} holder
  `;
  const holders = new Map(rows.map((row) => [row.id, row.holder]));
  return accounts.map((account) => (account?.kind === "service_account" ? (holders.get(account.id) ?? account) : account));
};

/** Whether two accounts work for the same: a person and the programs with all their rights count as one. */
export const sameHolder = async (one: SpaceAccount, other: SpaceAccount, db: SQL = sql): Promise<boolean> =>
  one.kind === "user" && other.kind === "user"
    ? one.id === other.id
    : (one.kind === other.kind && one.id === other.id) ||
      serviceAccounts.isOwnActor(await serviceAccounts.ownActors(one, db), other.kind, other.id);

/**
 * {@link holderOf} for the account in these two columns of a row, as a `LATERAL` item with `kind` and `id`. It finds
 * deleted accounts too.
 */
export const holderSql = (kind: SQLQuery, id: SQLQuery) => sql`LATERAL (
  SELECT CASE WHEN acting.person_id IS NULL THEN ${kind} ELSE 'user' END AS kind, COALESCE(acting.person_id, ${id}) AS id
  FROM (SELECT 1) AS one LEFT JOIN LATERAL (
    SELECT live.owned_by_user_id AS person_id FROM auth.service_accounts live
    WHERE ${kind} = 'service_account' AND live.id = ${id} AND live.account_access = 'owner'
    UNION ALL
    SELECT gone.person_id FROM auth.deleted_service_accounts gone
    WHERE ${kind} = 'service_account' AND gone.id = ${id} AND gone.access = 'owner'
    LIMIT 1
  ) acting ON true
)`;

/**
 * Whether the `holder` that {@link holderSql} found can hold a task now: a person who is still there, or an active
 * service account. One that is disabled, waits for its app or was deleted holds nothing.
 */
export const holderCountsSql = () => sql`CASE holder.kind
  WHEN 'user' THEN EXISTS (SELECT 1 FROM auth.users person WHERE person.id = holder.id)
  ELSE EXISTS (SELECT 1 FROM auth.service_accounts live WHERE live.id = holder.id AND live.status = 'active')
END`;

/**
 * The items assigned to this reader, as a subquery of IDs that starts from the assignments. Rows from before can name a
 * program with all rights of the person, and count as the person's.
 */
export const assignedItemIds = (reader: SpaceAccount) => sql`(
  SELECT ia.item_id FROM ${serviceAccounts.ownActorsSql(reader)} own
  JOIN spaces.item_assignees ia ON own.kind = 'user' AND ia.user_id = own.id
  UNION ALL
  SELECT ia.item_id FROM ${serviceAccounts.ownActorsSql(reader)} own
  JOIN spaces.item_assignees ia ON own.kind = 'service_account' AND ia.service_account_id = own.id
)`;

export const formerAccountMessages = i18n.define({
  baseLocale: "en",
  messages: {
    en: { user: "Former user", service_account: "Former service account" },
    de: { user: "Ehemaliger Benutzer", service_account: "Ehemaliges Dienstkonto" },
  },
});

export type NamedAccount = {
  label: string;
  avatarHash: string | null;
  /** False once nobody knows this ID any more: then the label says only what it was. */
  known: boolean;
  /** The service account was deleted. */
  gone: boolean;
};

/**
 * The names of these accounts for one reader, in their order: "Anna", "Anna via Backup script" or "Invoices". A deleted
 * service account keeps its name; whoever nobody knows any more is a former user or service account. The language is
 * the reader's, and `null` only where nobody reads the names.
 */
export const nameAccounts = async (accounts: readonly (SpaceAccount | null)[], locale: string | null): Promise<(NamedAccount | null)[]> => {
  if (!accounts.some(Boolean)) return accounts.map(() => null);
  const former = formerAccountMessages.resolve([locale ?? "en"]).t;
  const named = await resolveHistoryActors(
    accounts.map((account) => ({ account: account && { kind: account.kind === "user" ? "person" : "service_account", id: account.id } })),
    locale ? { locale } : {},
  );
  return accounts.map((account, index) => {
    if (!account) return null;
    const names = named[index] ?? null;
    const known = Boolean((names?.account ?? names?.person)?.name);
    return {
      known,
      label: names && known ? historyActorLabel(names, locale ?? undefined) : former[account.kind],
      avatarHash: names?.person?.avatarHash ?? null,
      gone: account.kind === "service_account" && (!known || names?.account?.deleted === true),
    };
  });
};
