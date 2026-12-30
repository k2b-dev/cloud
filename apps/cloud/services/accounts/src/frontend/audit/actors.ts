import { resolveHistoryActors } from "@k2b/cloud/server";
import type { AuditEvent } from "@k2b/cloud/services";
import { type HistoryActorNames, historyActorLabel } from "@k2b/cloud/shared";

export type AuditActors = ReadonlyMap<number, HistoryActorNames>;

/**
 * Who acted in the entries that a service account made, for an administrator. An administrator does not manage every
 * object, so an account of Code shows its general label. When the person of a key is gone, the sign-in name that the
 * entry kept stands alone. Entries of a person are missing here: they read as before.
 */
export const accountActors = async (
  events: readonly AuditEvent[],
  locale: string,
  options: { signInNames?: boolean } = {},
): Promise<AuditActors> => {
  const made = events.filter((event) => event.actor.account?.kind === "service_account");
  if (!made.length) return new Map();
  const named = await resolveHistoryActors(
    made.map((event) => ({ account: event.actor.account, personId: event.actor.userId, signInName: event.actor.uid })),
    { locale, ...options },
  );
  return new Map(made.flatMap((event, index) => (named[index] ? [[event.id, named[index]] as const] : [])));
};

/** The same for the log, which calls a person by the sign-in name. */
export const auditActors = (events: readonly AuditEvent[], locale: string): Promise<AuditActors> =>
  accountActors(events, locale, { signInNames: true });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The entries with the name of the service account they are about, where an entry holds only its id: a refused attempt, or
 * a change of an account whose name must not stay in the log. The names are the ones that an administrator sees when the
 * account acts, so an account of Code shows its general label. An entry that holds a name keeps it.
 */
export const nameAccountTargets = async (events: readonly AuditEvent[], locale: string): Promise<AuditEvent[]> => {
  const idOf = ({ target }: AuditEvent) =>
    target.type === "service_account" && !target.label && target.id && UUID.test(target.id) ? target.id.toLowerCase() : null;
  const ids = [...new Set(events.flatMap((event) => idOf(event) ?? []))];
  if (!ids.length) return [...events];
  const found = await resolveHistoryActors(
    ids.map((id) => ({ account: { kind: "service_account", id } })),
    { locale },
  );
  const names = new Map(
    found.flatMap((entry, index) => {
      const account = entry?.account;
      return account?.name ? [[ids[index], historyActorLabel({ person: null, account }, locale)] as const] : [];
    }),
  );
  return events.map((event) => {
    const label = names.get(idOf(event) ?? "");
    return label ? { ...event, target: { ...event.target, label } } : event;
  });
};
