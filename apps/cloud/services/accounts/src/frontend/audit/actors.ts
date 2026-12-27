import { resolveHistoryActors } from "@k2b/cloud/server";
import type { AuditEvent } from "@k2b/cloud/services";
import type { HistoryActorNames } from "@k2b/cloud/shared";

export type AuditActors = ReadonlyMap<number, HistoryActorNames>;

/**
 * Who acted in the entries that a service account made, for an administrator. An administrator does not manage every
 * object, so an account of Code shows its general label. Entries of a person are missing here: they read as before.
 */
export const accountActors = async (
  events: readonly AuditEvent[],
  locale: string,
  options: { signInNames?: boolean } = {},
): Promise<AuditActors> => {
  const made = events.filter((event) => event.actor.account?.kind === "service_account");
  if (!made.length) return new Map();
  const named = await resolveHistoryActors(
    made.map((event) => ({ account: event.actor.account, personId: event.actor.userId })),
    { locale, ...options },
  );
  return new Map(made.flatMap((event, index) => (named[index] ? [[event.id, named[index]] as const] : [])));
};

/**
 * The same for the log, which calls a person by the sign-in name. It comes from the stored id of the person and never
 * from `actor.uid`: when an account acts, each application writes something else there, often the account itself.
 */
export const auditActors = (events: readonly AuditEvent[], locale: string): Promise<AuditActors> =>
  accountActors(events, locale, { signInNames: true });
