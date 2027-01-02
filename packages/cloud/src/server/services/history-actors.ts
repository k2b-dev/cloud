import type { StoredServiceAccountKind } from "../../_internal/stored-service-account";
import type { CloudResourceRef } from "../../contracts/capabilities";
import { sql } from "../../runtime/clients";
import { toPgUuidArray } from "../../services/postgres";
import type { HistoryAccount, HistoryActorNames } from "../../shared/history-actor";
import { namedUsers } from "./access-display";
import { codeAccountOwner, codeAccountPresenter } from "./code-account-display";

/** What a history stores about who did something: ids, never a name. Only the audit log also keeps a sign-in name. */
export type HistoryActorIds = {
  /** The account that acted, as `requestCaller` names it. An entry from before accounts were stored has none. */
  account?: { kind: "person" | "service_account"; id: string } | null;
  /** The person whose rights applied, if there is one. An account with rights of its own is enough to find its owner. */
  personId?: string | null;
  /**
   * `actor.uid` of an entry of the audit log. It names the person once their account is gone, as in an entry that the
   * person made in the browser. A value that holds the id of the account is not a sign-in name and is left out.
   */
  signInName?: string | null;
};

/** For whom the names are. */
export type HistoryViewer = {
  locale?: string;
  /**
   * The object that this viewer manages, once your application has checked it. Only Code of exactly this object shows
   * the title. A history can hold Code of several objects, so one answer for the whole list does not exist.
   */
  managedObject?: CloudResourceRef;
  /** Calls people by their sign-in name, as the audit log does. */
  signInNames?: boolean;
};

const known = <T>(values: Iterable<T | null | undefined>) => [
  ...new Set([...values].filter((value): value is T => value !== null && value !== undefined)),
];

type NamedAccount = {
  id: string;
  name: string;
  /** Null for an account of a person with rights of its own. */
  kind: StoredServiceAccountKind | null;
  title: string | null;
  handle: string | null;
  status: string;
  avatar_hash: string | null;
  person_id: string | null;
  deleted: boolean;
};

/**
 * The service accounts behind these ids, in one query, also what Cloud keeps of deleted ones. Only a history asks for
 * those: whoever grants a right must not find them, so `resolveDisplayNames` has a query of its own.
 */
const namedAccounts = async (ids: readonly string[], db: typeof sql): Promise<Map<string, NamedAccount>> => {
  if (!ids.length) return new Map();
  const wanted = toPgUuidArray([...ids]);
  const accounts = await db<NamedAccount[]>`
    SELECT id, name, kind, title, handle, status, avatar_hash, owned_by_user_id AS person_id, false AS deleted
    FROM auth.service_accounts
    WHERE id = ANY(${wanted}::uuid[])
    UNION ALL
    SELECT id, name, kind, NULL, NULL, 'disabled', NULL, person_id, true
    FROM auth.deleted_service_accounts kept
    WHERE id = ANY(${wanted}::uuid[]) AND NOT EXISTS (SELECT 1 FROM auth.service_accounts live WHERE live.id = kept.id)`;
  return new Map(accounts.map((account) => [account.id, account]));
};

/**
 * Names who did something, for one viewer. The answer has the order and the length of `entries`; an entry that names
 * nobody, such as work of Cloud itself, gives null. However long the list is, it takes one query for the service
 * accounts and one for the people.
 *
 * A deleted service account keeps its name. The title of an object that owns Code appears only when `viewer` names this
 * object as the managed one. Show the result with `HistoryActorName` or `historyActorLabel`.
 *
 * Inside a transaction pass it as `db`, so that the names do not wait for a second connection.
 */
export const resolveHistoryActors = async (
  entries: readonly HistoryActorIds[],
  viewer: HistoryViewer = {},
  db: typeof sql = sql,
): Promise<(HistoryActorNames | null)[]> => {
  const accountId = (entry: HistoryActorIds) => (entry.account?.kind === "service_account" ? entry.account.id : null);
  const accounts = await namedAccounts(known(entries.map(accountId)), db);
  /** Only an account that belongs to a person appears together with that person. Who created it does not matter. */
  const personId = (entry: HistoryActorIds) => {
    const account = accounts.get(accountId(entry) ?? "");
    if (account && !account.person_id) return null;
    return entry.personId ?? account?.person_id ?? (entry.account?.kind === "person" ? entry.account.id : null);
  };
  const people = await namedUsers(known(entries.map(personId)), db);

  const { locale, managedObject } = viewer;
  const presentCode = codeAccountPresenter({ locale });
  const presentManagedCode = codeAccountPresenter({ locale, canManageTarget: true });
  const isManaged = (name: string) => {
    const owner = codeAccountOwner(name);
    return owner?.kind === "resource" && owner.ref.type === managedObject?.type && owner.ref.id === managedObject.id;
  };
  const shown = new Map<string, HistoryAccount>();
  for (const id of known(entries.map(accountId))) {
    const account = accounts.get(id);
    const name =
      account?.kind === "code" ? (await (isManaged(account.name) ? presentManagedCode : presentCode)(account)).displayName : account?.name;
    shown.set(id, {
      id,
      ...(name ? { name } : {}),
      ...(account?.avatar_hash ? { avatarHash: account.avatar_hash } : {}),
      ...(account && !account.deleted ? {} : { deleted: true }),
    });
  }

  return entries.map((entry) => {
    const id = personId(entry);
    const user = id ? people.get(id) : undefined;
    const kept = entry.signInName && !entry.signInName.includes(accountId(entry) ?? "\0") ? entry.signInName : undefined;
    const name = user ? (viewer.signInNames ? user.signInName : user.displayName) : kept;
    const person = id
      ? {
          id,
          ...(name ? { name } : {}),
          ...(user?.avatarHash ? { avatarHash: user.avatarHash } : {}),
        }
      : null;
    // The names of a deleted person's accounts left together with the person.
    const account = person && !user ? null : (shown.get(accountId(entry) ?? "") ?? null);
    return person || account ? { person, account } : null;
  });
};
