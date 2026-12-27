import type { ServiceAccountAccess } from "../../contracts/shared";
import { sql } from "../../runtime/clients";
import { toPgUuidArray } from "../../services/postgres";
import type { ServiceAccountKind } from "../../services/service-accounts";
import type { HistoryAccount, HistoryActorNames } from "../../shared/history-actor";
import { namedUsers } from "./access-display";
import { type CodeAccountDisplayContext, codeAccountPresenter } from "./code-account-display";

/** What a history stores about who did something: ids, never a name. */
export type HistoryActorIds = {
  /** The account that acted, as `requestCaller` names it. An entry from before accounts were stored has none. */
  account?: { kind: "person" | "service_account"; id: string } | null;
  /** The person whose rights applied, if there is one. */
  personId?: string | null;
};

const known = <T>(values: Iterable<T | null | undefined>) => [
  ...new Set([...values].filter((value): value is T => value !== null && value !== undefined)),
];

type NamedAccount = {
  id: string;
  name: string;
  kind: ServiceAccountKind;
  title: string | null;
  handle: string | null;
  status: string;
  avatar_hash: string | null;
  person_id: string | null;
  access: ServiceAccountAccess;
  deleted: boolean;
};

/**
 * The service accounts behind these ids, in one query, also what Cloud keeps of deleted ones. Only a history asks for
 * those: whoever grants a right must not find them, so `resolveDisplayNames` has a query of its own.
 */
const namedAccounts = async (ids: readonly string[]): Promise<Map<string, NamedAccount>> => {
  if (!ids.length) return new Map();
  const wanted = toPgUuidArray([...ids]);
  const accounts = await sql<NamedAccount[]>`
    SELECT id, name, kind, title, handle, status, avatar_hash, owned_by_user_id AS person_id, account_access AS access, false AS deleted
    FROM auth.service_accounts
    WHERE id = ANY(${wanted}::uuid[])
    UNION ALL
    SELECT id, name, kind, NULL, NULL, 'disabled', NULL, person_id, access, true
    FROM auth.deleted_service_accounts kept
    WHERE id = ANY(${wanted}::uuid[]) AND NOT EXISTS (SELECT 1 FROM auth.service_accounts live WHERE live.id = kept.id)`;
  return new Map(accounts.map((account) => [account.id, account]));
};

/**
 * Names who did something, for one viewer. The answer has the order and the length of `entries`; an entry that names
 * nobody, such as work of Cloud itself, gives null. However long the list is, it takes one query for the service
 * accounts and one for the people.
 *
 * A deleted service account keeps its name. The title of an object that owns Code appears only when `context` says that
 * the viewer manages this object, as in `resolveDisplayNames`. Show the result with `HistoryActorName` or
 * `historyActorLabel`.
 */
export const resolveHistoryActors = async (
  entries: readonly HistoryActorIds[],
  context: CodeAccountDisplayContext = {},
): Promise<(HistoryActorNames | null)[]> => {
  const accountId = (entry: HistoryActorIds) => (entry.account?.kind === "service_account" ? entry.account.id : null);
  const accounts = await namedAccounts(known(entries.map(accountId)));
  /** Only an account that uses the rights of a person appears together with that person, whoever created it. */
  const personId = (entry: HistoryActorIds) => {
    const account = accounts.get(accountId(entry) ?? "");
    if (account && account.access !== "owner") return null;
    return entry.personId ?? account?.person_id ?? (entry.account?.kind === "person" ? entry.account.id : null);
  };
  const people = await namedUsers(known(entries.map(personId)));

  const presentCode = codeAccountPresenter(context);
  const shown = new Map<string, HistoryAccount>();
  for (const id of known(entries.map(accountId))) {
    const account = accounts.get(id);
    const name = account?.kind === "code" ? (await presentCode(account)).displayName : account?.name;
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
    const person = id
      ? { id, ...(user ? { name: user.displayName } : {}), ...(user?.avatarHash ? { avatarHash: user.avatarHash } : {}) }
      : null;
    // The names of a deleted person's accounts left together with the person.
    const account = person && !user ? null : (shown.get(accountId(entry) ?? "") ?? null);
    return person || account ? { person, account } : null;
  });
};
