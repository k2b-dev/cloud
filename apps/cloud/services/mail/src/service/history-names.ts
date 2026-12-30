import { sql } from "@k2b/cloud";
import { resolveHistoryActors } from "@k2b/cloud/server";
import { historyActorLabel } from "@k2b/cloud/shared";
import { MAIL_APP_ID, MAILBOX_RESOURCE_TYPE } from "../app-identity";

type HistoryEntryActor = {
  kind: string;
  id: string | null;
  displayName: string;
  /** From an entry of the audit log: the person whose rights applied, and how this person signed in. */
  personId?: string | null;
  signInName?: string | null;
};

type HistoryNamesViewer = { locale?: string; managedMailboxId?: string | null };

const historyViewer = async ({ locale, managedMailboxId }: HistoryNamesViewer) => {
  const [mailbox] = managedMailboxId
    ? await sql<{ short_id: string }[]>`SELECT short_id FROM mail.mailboxes WHERE id = ${managedMailboxId}::uuid`
    : [];
  return { locale, ...(mailbox ? { managedObject: { type: `${MAIL_APP_ID}.${MAILBOX_RESOURCE_TYPE}`, id: mailbox.short_id } } : {}) };
};

/**
 * Names the service accounts among those who did something in Mail, as every history of Cloud does: a deleted
 * account keeps its name, an account of a person appears with this person, and Code shows its title only to those who manage
 * the mailbox (`managedMailboxId`). Everybody else keeps their name. Without a service account it takes no query. Call it outside a transaction.
 */
export const nameHistoryAccounts = async <Actor extends HistoryEntryActor>(
  actors: readonly Actor[],
  viewer: HistoryNamesViewer,
): Promise<Actor[]> => {
  const isAccount = (actor: Actor) => actor.kind === "service_account" && actor.id !== null;
  if (!actors.some(isAccount)) return [...actors];
  const named = await resolveHistoryActors(
    actors.map((actor) =>
      isAccount(actor) && actor.id
        ? { account: { kind: "service_account", id: actor.id }, personId: actor.personId, signInName: actor.signInName }
        : {},
    ),
    await historyViewer(viewer),
  );
  return actors.map((actor, index) => {
    const found = named[index];
    return found ? { ...actor, displayName: historyActorLabel(found, viewer.locale) } : actor;
  });
};

/**
 * Names those to whom an entry assigned a conversation, by the ID that it stores. Every ID gets a name, also when the
 * account or the person was deleted, so an entry never changes its meaning. Call it outside a transaction.
 */
export const nameHistoryAssignees = async (
  ids: readonly string[],
  viewer: HistoryNamesViewer,
): Promise<Map<string, { id: string; displayName: string; avatarHash: string | null; type?: "service_account" }>> => {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return new Map();
  const options = await historyViewer(viewer);
  const accounts = await resolveHistoryActors(
    wanted.map((id) => ({ account: { kind: "service_account", id } })),
    options,
  );
  // The entry does not say what an ID stands for: whatever was never an account is a person.
  const isAccount = (index: number) => Boolean(accounts[index]?.person || accounts[index]?.account?.name);
  const people = await resolveHistoryActors(
    wanted.map((id, index) => (isAccount(index) ? {} : { account: { kind: "person", id } })),
    options,
  );
  return new Map(
    wanted.flatMap((id, index) => {
      const found = isAccount(index) ? accounts[index] : people[index];
      if (!found) return [];
      return [
        [
          id,
          {
            id,
            displayName: historyActorLabel(found, viewer.locale),
            avatarHash: isAccount(index) ? null : (found.person?.avatarHash ?? null),
            ...(isAccount(index) ? { type: "service_account" as const } : {}),
          },
        ] as const,
      ];
    }),
  );
};
