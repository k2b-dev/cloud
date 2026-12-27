import type { HistoryAccount, HistoryActorNames } from "../../shared/history-actor";
import { namedServiceAccounts, namedUsers } from "./access-display";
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
  const accounts = await namedServiceAccounts(known(entries.map(accountId)), { deleted: true });
  /** Only an account that uses the rights of a person appears together with that person, whoever created it. */
  const personId = (entry: HistoryActorIds) => {
    const account = accounts.get(accountId(entry) ?? "");
    if (account && account.account_access !== "owner") return null;
    return entry.personId ?? account?.owned_by_user_id ?? (entry.account?.kind === "person" ? entry.account.id : null);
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
